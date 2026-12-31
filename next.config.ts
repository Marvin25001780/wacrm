import type { NextConfig } from "next";

/**
 * Baseline security headers applied to every response.
 *
 * CSP is enforced. Las rutas del widget público (`/webchat/*`,
 * `/chatear`) reciben la misma política con `frame-ancestors *` para
 * poder incrustarse; el resto del CRM usa `frame-ancestors 'none'`.
 *
 * El resto de los headers son bloqueos directos:
 *   - HSTS: only meaningful on HTTPS (no-op on http://localhost).
 *   - X-Content-Type-Options / Referrer-Policy: baseline OWASP
 *     hardening, no behavioural cost.
 *   - X-Frame-Options: DENY everywhere except the public chat widget
 *     (`/webchat/*` and `/chatear`), which must be embeddable by the
 *     landing and by customer sites. Those routes enforce
 *     `Content-Security-Policy: frame-ancestors *` instead.
 *   - Permissions-Policy: we don't use camera / microphone / etc, so
 *     deny them. A supply-chain compromise or a forgotten plugin
 *     can't silently opt back in.
 */
const CSP_DIRECTIVES = [
  "default-src 'self'",
  // Next.js needs 'unsafe-inline' for its inline hydration script
  // and 'unsafe-eval' in dev + some production optimisations.
  // Nonce-based CSP is a later project.
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://connect.facebook.net",
  "worker-src 'self' blob:",
  // Tailwind + inline style attributes on lots of components.
  "style-src 'self' 'unsafe-inline'",
  // Avatares en buckets públicos, contacto (URLs https pegadas desde
  // la UI), OG images y data URLs.
  "img-src 'self' data: blob: https:",
  // Previews de audio/video (blob: de MediaRecorder) y grabaciones
  // servidas por URL firmada de Supabase o CDN externo heredado.
  "media-src 'self' blob: https:",
  "font-src 'self' data:",
  // Supabase REST + realtime (WSS), LiveKit (voz), Facebook SDK y
  // cualquier integración externa configurable por el negocio
  // (OpenReplay, etc.). El script-src sigue siendo el control fuerte.
  "connect-src 'self' https: wss: ws://localhost:* http://localhost:*",
  // Popup de Facebook Login / Embedded Signup.
  "frame-src 'self' https://www.facebook.com https://web.facebook.com https://connect.facebook.net",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "manifest-src 'self'",
];

function buildCsp(frameAncestors: string): string {
  return [...CSP_DIRECTIVES, `frame-ancestors ${frameAncestors}`].join("; ");
}

const CSP_SELF = buildCsp("'none'");
const CSP_EMBEDDABLE = buildCsp("*");

const SECURITY_HEADERS = [
  {
    key: "Strict-Transport-Security",
    value: "max-age=63072000; includeSubDomains; preload",
  },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    // Microphone is allowed for same-origin (`self`) so the inbox
    // composer can record voice notes via MediaRecorder. Everything
    // else stays denied — a compromised dependency can't silently grab
    // the camera / geolocation / etc.
    key: "Permissions-Policy",
    value: "camera=(), microphone=(self), geolocation=(), payment=(), usb=()",
  },
] as const;

const nextConfig: NextConfig = {
  /**
   * Politica de actualizacion de seguridad: mantiene el comando
   * `next upgrade` alineado con el canal de parches recomendado.
   */
  experimental: {
    agentUpgrade: "security",
  },
  /**
   * Cache-Control policy.
   *
   * Why this exists:
   *   Hostinger's CDN was applying `s-maxage=31536000` (1 year) to
   *   prerendered HTML pages by default. When a new deploy shipped
   *   fresh Turbopack chunk hashes, the edge kept serving year-old
   *   HTML referencing chunk filenames that no longer existed on
   *   disk — result: HTML 200, every /_next/static/*.js and .css
   *   came back 404, the page rendered unstyled. Private/incognito
   *   did nothing because the cache is server-side.
   *
   * Strategy:
   *   - /_next/static/* — leave to Next. Turbopack dev chunks can go
   *     stale if we force immutable caching here; Next already emits
   *     the correct production headers for hashed assets.
   *   - /api/*          — no-store. API responses are per-user and
   *     must never be shared across requests at the edge.
   *   - Everything else — public, brief s-maxage + generous
   *     stale-while-revalidate. The edge serves instantly from cache
   *     for the first 5 min, then returns cached content while
   *     refreshing in the background for up to 24 h. A deploy's
   *     chunk-hash drift self-heals within ~5 min with no user-
   *     visible latency.
   *
   *   Note: dynamic dashboard routes (/inbox, /contacts, /pipelines,
   *   /broadcasts, etc.) are server-rendered per request — Next.js
   *   and Supabase auth already prevent them from being served
   *   from a shared cache. The s-maxage here is a ceiling; Next.js
   *   and auth middleware still set `private` / `no-store` for
   *   per-user responses.
   *
   * Security headers are appended via a separate catch-all rule
   * below — Next.js merges headers from every matching rule, so
   * they apply to every response regardless of which cache rule
   * matched.
   */
  async headers() {
    return [
      {
        source: "/api/:path*",
        headers: [{ key: "Cache-Control", value: "no-store" }],
      },
      {
        source: "/:path((?!_next/static|_next/image|api).*)",
        headers: [
          {
            key: "Cache-Control",
            value:
              "public, max-age=0, s-maxage=300, stale-while-revalidate=86400",
          },
        ],
      },
      {
        // X-Frame-Options sigue bloqueando el resto del CRM y la
        // landing; el widget público de chat necesita poder vivir
        // dentro de un iframe (landing y sitios de clientes).
        source: "/:path((?!webchat|chatear).*)",
        headers: [{ key: "X-Frame-Options", value: "DENY" }],
      },
      {
        // CSP estricta para todo lo que no sea el widget incrustable.
        source: "/:path((?!webchat|chatear).*)",
        headers: [{ key: "Content-Security-Policy", value: CSP_SELF }],
      },
      {
        source: "/webchat/:path*",
        headers: [
          { key: "Content-Security-Policy", value: CSP_EMBEDDABLE },
        ],
      },
      {
        source: "/chatear",
        headers: [
          { key: "Content-Security-Policy", value: CSP_EMBEDDABLE },
        ],
      },
      {
        // Brand logos are plain files whose bytes we occasionally change
        // (e.g. fixing a broken download). Never let the edge hold a
        // long-lived stale copy: always revalidate so a fresh deploy is
        // visible immediately.
        source: "/logos/:path*",
        headers: [
          { key: "Cache-Control", value: "public, max-age=0, must-revalidate" },
        ],
      },
      {
        // Security headers on every response, including /_next/static
        // assets (nosniff matters there) and /api/* (HSTS + referrer-
        // policy don't hurt).
        source: "/:path*",
        headers: [...SECURITY_HEADERS],
      },
    ];
  },
};

export default nextConfig;
