import { describe, expect, it } from "vitest";

import {
  buildPortalUrl,
  isValidPortalToken,
  normalizeSignerName,
  portalDaysLeft,
  portalFailureMessage,
  portalLinkState,
  portalPath,
  signerNameError,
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

describe("signerNameError", () => {
  it("acepta nombres reales, con acentos y espacios repetidos", () => {
    expect(normalizeSignerName("  María   José  Pérez ")).toBe(
      "María José Pérez"
    );
    expect(signerNameError("María José Pérez")).toBeNull();
    expect(signerNameError("José O'Connor")).toBeNull();
    expect(signerNameError("Ana-María")).toBeNull();
  });

  it("rechaza vacíos, solo números y controles", () => {
    expect(signerNameError("")).toMatch(/nombre/i);
    expect(signerNameError("   ")).toMatch(/nombre/i);
    expect(signerNameError("123456")).toMatch(/letras/i);
    expect(signerNameError("Ana\u0000Pérez")).toMatch(/caracteres/i);
  });

  it("rechaza nombres por debajo o por encima del límite", () => {
    expect(signerNameError("Al")).toMatch(/nombre/i);
    expect(signerNameError("A".repeat(121))).toMatch(/largo/i);
  });
});
