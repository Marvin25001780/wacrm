// ============================================================
// Etiquetas legibles de dispositivo a partir del User-Agent.
// Puro y testeable: la API de sesiones lo usa para guardar
// browser / os / device_type / device_label una sola vez.
// ============================================================

export type DeviceType = "desktop" | "mobile" | "tablet" | "unknown";

export interface ParsedDevice {
  browser: string;
  os: string;
  deviceType: DeviceType;
  label: string;
}

export function parseUserAgent(userAgent: string | null | undefined): ParsedDevice {
  const ua = userAgent ?? "";

  let browser = "Navegador desconocido";
  if (/Edg\//i.test(ua)) browser = "Edge";
  else if (/OPR\/|Opera/i.test(ua)) browser = "Opera";
  else if (/Chrome\/|CriOS\//i.test(ua)) browser = "Chrome";
  else if (/Firefox\/|FxiOS\//i.test(ua)) browser = "Firefox";
  else if (/Safari\//i.test(ua)) browser = "Safari";

  let os = "Sistema desconocido";
  if (/iPhone|iPad|iPod/i.test(ua)) os = "iOS";
  else if (/Android/i.test(ua)) os = "Android";
  else if (/Windows/i.test(ua)) os = "Windows";
  else if (/Mac OS X|Macintosh/i.test(ua)) os = "macOS";
  else if (/CrOS/i.test(ua)) os = "ChromeOS";
  else if (/Linux/i.test(ua)) os = "Linux";

  let deviceType: DeviceType = "unknown";
  if (/iPad|Tablet/i.test(ua)) deviceType = "tablet";
  else if (/Mobi|iPhone|Android/i.test(ua)) deviceType = "mobile";
  else if (/Windows|Macintosh|Mac OS X|Linux|CrOS/i.test(ua)) deviceType = "desktop";

  return {
    browser,
    os,
    deviceType,
    label: `${browser} en ${os}`,
  };
}

/** IP del cliente a partir de los headers de proxy (Vercel). */
export function clientIpFromHeaders(headers: Headers): string | null {
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  return headers.get("x-real-ip")?.trim() || null;
}

export interface ClientLocation {
  city: string | null;
  region: string | null;
  country: string | null;
}

/**
 * Geolocalización aproximada que agrega Vercel (cabeceras `x-vercel-ip-*`)
 * o Cloudflare (`cf-ipcity`, `cf-region`, `cf-ipcountry`). Nunca falla:
 * si no hay headers devuelve nulls.
 */
export function clientLocationFromHeaders(headers: Headers): ClientLocation {
  const clean = (value: string | null) => {
    if (!value) return null;
    let decoded = value;
    try {
      decoded = decodeURIComponent(value);
    } catch {
      // Header malformado: se usa tal cual.
    }
    const trimmed = decoded.trim();
    return trimmed ? trimmed.slice(0, 120) : null;
  };

  return {
    city: clean(headers.get("x-vercel-ip-city") ?? headers.get("cf-ipcity")),
    region:
      clean(headers.get("x-vercel-ip-country-region")) ?? clean(headers.get("cf-region")),
    country: clean(headers.get("x-vercel-ip-country") ?? headers.get("cf-ipcountry")),
  };
}

/** Formato común de IP/ubicación para la lista de sesiones. */
export function formatLocation(location: ClientLocation): string {
  const parts = [location.city, location.region, location.country].filter(
    (part): part is string => Boolean(part),
  );
  return parts.join(", ");
}
