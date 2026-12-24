import type { ClientLocation } from "./device";
import {
  clientIpFromHeaders,
  clientLocationFromHeaders,
  parseUserAgent,
} from "./device";

export const CLIENT_SESSION_ID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isValidClientSessionId(value: unknown): value is string {
  return typeof value === "string" && CLIENT_SESSION_ID_RE.test(value);
}

export interface SessionMeta {
  device_label: string;
  browser: string;
  os: string;
  device_type: string;
  user_agent: string | null;
  ip: string | null;
  city: string | null;
  region: string | null;
  country: string | null;
}

export function collectSessionMeta(request: Request): SessionMeta {
  const headers = request.headers;
  const userAgent = headers.get("user-agent");
  const parsed = parseUserAgent(userAgent);
  const location: ClientLocation = clientLocationFromHeaders(headers);

  return {
    device_label: parsed.label,
    browser: parsed.browser,
    os: parsed.os,
    device_type: parsed.deviceType,
    user_agent: userAgent ? userAgent.slice(0, 500) : null,
    ip: clientIpFromHeaders(headers),
    city: location.city,
    region: location.region,
    country: location.country,
  };
}
