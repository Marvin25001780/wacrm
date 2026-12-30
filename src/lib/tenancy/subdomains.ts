// ============================================================
// Subdominios por negocio (empresa.nexusbpo.space)
//
// Helpers puros y sin I/O, compartidos por el middleware (servidor)
// y el selector de negocio (cliente). La fuente de verdad del
// dominio base es `NEXT_PUBLIC_ROOT_DOMAIN`; si no está definida se
// usa `nexusbpo.space`.
//
// La lista de slugs reservados está espejada en
// `supabase/migrations/165_account_subdomains.sql`.
// ============================================================

export const DEFAULT_ROOT_DOMAIN = "nexusbpo.space";

export const RESERVED_ACCOUNT_SLUGS: readonly string[] = [
  "www",
  "api",
  "app",
  "admin",
  "cliente",
  "clientes",
  "soporte",
  "portal",
  "webchat",
  "pagar",
  "chatear",
  "login",
  "signup",
  "forgot-password",
  "join",
  "settings",
  "dashboard",
  "auth",
  "supabase",
  "static",
  "assets",
  "mail",
  "smtp",
  "imap",
  "ftp",
  "cdn",
  "blog",
  "help",
  "ayuda",
  "status",
  "staging",
  "dev",
  "test",
  "crm",
  "nexus",
  "nexusbpo",
  // Marketplace Drostig (Fase 1): PWA pública en drostig.<dominio>.
  "drostig",
] as const;

const ACCOUNT_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,30}[a-z0-9]$/;

/** Normaliza `NEXT_PUBLIC_ROOT_DOMAIN` a un dominio sin esquema ni punto final. */
export function normalizeRootDomain(value?: string | null): string {
  const raw = (value ?? "")
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, "")
    .replace(/\/.*$/, "")
    .replace(/:\d+$/, "")
    .replace(/^\.+|\.+$/g, "");
  return raw || DEFAULT_ROOT_DOMAIN;
}

/** Dominio base configurado en el entorno. */
export function getRootDomain(): string {
  return normalizeRootDomain(process.env.NEXT_PUBLIC_ROOT_DOMAIN);
}

export function normalizeAccountSlug(value: string): string {
  return value.trim().toLowerCase();
}

/** Valida formato y lista de reservados (minúsculas, 2-32 caracteres). */
export function isValidAccountSlug(value: string): boolean {
  const slug = normalizeAccountSlug(value);
  if (!ACCOUNT_SLUG_RE.test(slug)) return false;
  return !RESERVED_ACCOUNT_SLUGS.includes(slug);
}

function hostnameOnly(host: string): string {
  return host
    .split(",")[0]
    .trim()
    .toLowerCase()
    .replace(/:\d+$/, "")
    .replace(/^\.+|\.+$/g, "");
}

/**
 * Extrae el slug de un host `slug.<rootDomain>`.
 * Devuelve `null` para el dominio raíz, `www.`, hosts ajenos o
 * subdominios con más de una etiqueta (`a.b.nexusbpo.space`).
 */
export function extractTenantSlug(
  host: string | null | undefined,
  rootDomain?: string,
): string | null {
  if (!host) return null;
  const hostname = hostnameOnly(host);
  if (!hostname) return null;

  const root = normalizeRootDomain(rootDomain ?? process.env.NEXT_PUBLIC_ROOT_DOMAIN);
  const bareRoot = root.replace(/^www\./, "");
  if (
    hostname === root ||
    hostname === bareRoot ||
    hostname === `www.${bareRoot}`
  ) {
    return null;
  }

  const suffix = `.${bareRoot}`;
  if (!hostname.endsWith(suffix)) return null;
  const sub = hostname.slice(0, -suffix.length);
  if (!sub || sub.includes(".")) return null;
  if (!isValidAccountSlug(sub)) return null;
  return sub;
}

/**
 * `drostig.<dominio-base>` es el host público del marketplace
 * (PWA de clientes). No es un negocio del CRM: el proxy lo reescribe
 * a las rutas `/drostig/*` en lugar de resolver membresía.
 */
export function isDrostigHost(
  host: string | null | undefined,
  rootDomain?: string,
): boolean {
  if (!host) return false;
  const hostname = hostnameOnly(host);
  if (!hostname) return false;
  const root = normalizeRootDomain(rootDomain ?? process.env.NEXT_PUBLIC_ROOT_DOMAIN)
    .replace(/^www\./, "");
  return hostname === `drostig.${root}`;
}

/**
 * Rutas públicas que siguen funcionando en un subdominio aunque el
 * visitante no sea miembro del negocio (portal del deudor, webchat,
 * enlaces de pago y webhooks de canales).
 */
const PUBLIC_TENANT_PREFIXES = [
  "/portal",
  "/pagar",
  "/webchat",
  "/chatear",
  "/api/webhooks",
  "/api/whatsapp/webhook",
  "/api/portal",
  "/api/pagar",
  "/api/webchat",
  "/api/email/webhook",
] as const;

/**
 * Host público de un negocio: `<slug>.<dominio-base>`.
 */
export function buildTenantHost(slug: string, rootDomain?: string): string {
  const root = normalizeRootDomain(rootDomain).replace(/^www\./, "");
  return `${normalizeAccountSlug(slug)}.${root}`;
}

export function isPublicTenantPath(pathname: string): boolean {
  return PUBLIC_TENANT_PREFIXES.some(
    (prefix) =>
      pathname === prefix ||
      pathname.startsWith(`${prefix}/`),
  );
}
