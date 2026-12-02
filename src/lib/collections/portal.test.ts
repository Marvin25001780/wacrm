import { describe, expect, it } from "vitest";

import {
  buildPortalUrl,
  isValidPortalToken,
  portalDaysLeft,
  portalFailureMessage,
  portalLinkState,
  portalPath,
} from "./portal";

const TOKEN = "A".repeat(43);

describe("isValidPortalToken", () => {
  it("acepta un token base64url de 43 caracteres", () => {
    expect(isValidPortalToken(TOKEN)).toBe(true);
    expect(isValidPortalToken("abcDEF0123_-".padEnd(43, "x"))).toBe(true);
  });

  it("rechaza vacíos, longitudes distintas y caracteres raros", () => {
    expect(isValidPortalToken("")).toBe(false);
    expect(isValidPortalToken(null)).toBe(false);
    expect(isValidPortalToken("A".repeat(42))).toBe(false);
    expect(isValidPortalToken("A".repeat(44))).toBe(false);
    expect(isValidPortalToken(`${"A".repeat(42)}+`)).toBe(false);
    expect(isValidPortalToken(`${"A".repeat(42)}/`)).toBe(false);
  });
});

describe("portalPath y buildPortalUrl", () => {
  it("arma la ruta pública sin duplicar la barra final", () => {
    expect(portalPath(TOKEN)).toBe(`/portal/${TOKEN}`);
    expect(buildPortalUrl("https://nexusbpo.space", TOKEN)).toBe(
      `https://nexusbpo.space/portal/${TOKEN}`
    );
    expect(buildPortalUrl("https://nexusbpo.space///", TOKEN)).toBe(
      `https://nexusbpo.space/portal/${TOKEN}`
    );
  });
});

describe("portalLinkState", () => {
  const now = new Date("2026-12-02T12:00:00Z");

  it("marca activo un enlace vigente", () => {
    expect(
      portalLinkState({ expires_at: "2026-12-20T12:00:00Z", revoked_at: null }, now)
    ).toBe("active");
  });

  it("marca revocado aunque no haya vencido", () => {
    expect(
      portalLinkState(
        { expires_at: "2026-12-20T12:00:00Z", revoked_at: "2026-12-01T00:00:00Z" },
        now
      )
    ).toBe("revoked");
  });

  it("marca vencido cuando la fecha ya pasó", () => {
    expect(
      portalLinkState({ expires_at: "2026-12-01T12:00:00Z", revoked_at: null }, now)
    ).toBe("expired");
  });

  it("trata una fecha inválida como vencida", () => {
    expect(
      portalLinkState({ expires_at: "no-es-fecha", revoked_at: null }, now)
    ).toBe("expired");
  });
});

describe("portalDaysLeft", () => {
  const now = new Date("2026-12-02T12:00:00Z");

  it("redondea hacia arriba los días restantes", () => {
    expect(portalDaysLeft("2026-12-03T12:00:00Z", now)).toBe(1);
    expect(portalDaysLeft("2026-12-05T00:00:00Z", now)).toBe(3);
  });

  it("devuelve 0 cuando ya venció o la fecha es inválida", () => {
    expect(portalDaysLeft("2026-12-01T12:00:00Z", now)).toBe(0);
    expect(portalDaysLeft("", now)).toBe(0);
  });
});

describe("portalFailureMessage", () => {
  it("explica cada motivo sin culpar al deudor", () => {
    expect(portalFailureMessage("expired")).toMatch(/venció/);
    expect(portalFailureMessage("revoked")).toMatch(/revocó/);
    expect(portalFailureMessage("not_found")).toMatch(/no es válido/);
    expect(portalFailureMessage("server_error")).toMatch(/Intenta de nuevo/);
  });
});
