import { describe, expect, it } from "vitest";

import {
  clientIpFromHeaders,
  clientLocationFromHeaders,
  formatLocation,
  parseUserAgent,
} from "./device";

describe("parseUserAgent", () => {
  it("detecta Chrome en Windows como escritorio", () => {
    const parsed = parseUserAgent(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36",
    );
    expect(parsed).toMatchObject({
      browser: "Chrome",
      os: "Windows",
      deviceType: "desktop",
      label: "Chrome en Windows",
    });
  });

  it("detecta Safari en iPhone como móvil", () => {
    const parsed = parseUserAgent(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile Safari/604.1",
    );
    expect(parsed.os).toBe("iOS");
    expect(parsed.browser).toBe("Safari");
    expect(parsed.deviceType).toBe("mobile");
  });

  it("detecta Android Chrome como móvil y Edge como navegador", () => {
    expect(
      parseUserAgent(
        "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36",
      ).deviceType,
    ).toBe("mobile");
    expect(
      parseUserAgent("Mozilla/5.0 (Windows NT 10.0) Chrome/120.0 Edg/120.0").browser,
    ).toBe("Edge");
  });

  it("devuelve valores desconocidos con User-Agent vacío", () => {
    expect(parseUserAgent(null)).toMatchObject({
      browser: "Navegador desconocido",
      os: "Sistema desconocido",
      deviceType: "unknown",
    });
  });
});

describe("clientIpFromHeaders / location", () => {
  it("toma la primera IP de x-forwarded-for", () => {
    const h = new Headers({ "x-forwarded-for": "190.1.2.3, 10.0.0.1" });
    expect(clientIpFromHeaders(h)).toBe("190.1.2.3");
    expect(clientIpFromHeaders(new Headers({ "x-real-ip": "8.8.8.8" }))).toBe("8.8.8.8");
    expect(clientIpFromHeaders(new Headers())).toBeNull();
  });

  it("lee ciudad/país codificados de Vercel y arma la etiqueta", () => {
    const location = clientLocationFromHeaders(
      new Headers({
        "x-vercel-ip-city": "Caracas",
        "x-vercel-ip-country-region": "DC",
        "x-vercel-ip-country": "VE",
      }),
    );
    expect(location).toEqual({ city: "Caracas", region: "DC", country: "VE" });
    expect(formatLocation(location)).toBe("Caracas, DC, VE");
    expect(formatLocation({ city: null, region: null, country: null })).toBe("");
  });
});
