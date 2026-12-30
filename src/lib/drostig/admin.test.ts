import { describe, expect, it } from "vitest";

import {
  isDrostigAdminEmail,
  isKycDecision,
  isReservationOverdue,
  isReservationResolution,
  parseAdminEmails,
  shortSubOrderId,
} from "./admin";

describe("parseAdminEmails", () => {
  it("separa por comas, espacios o punto y coma, sin duplicados", () => {
    expect(
      parseAdminEmails(" Admin@Nexus.cl , soporte@nexus.cl; admin@nexus.cl "),
    ).toEqual(["admin@nexus.cl", "soporte@nexus.cl"]);
  });

  it("ignora vacíos y textos que no son correo", () => {
    expect(parseAdminEmails("")).toEqual([]);
    expect(parseAdminEmails(undefined)).toEqual([]);
    expect(parseAdminEmails("no-es-correo, , @, a@b.co")).toEqual(["a@b.co"]);
  });
});

describe("isDrostigAdminEmail", () => {
  it("compara sin distinguir mayúsculas ni espacios", () => {
    expect(
      isDrostigAdminEmail("  ADMIN@nexus.cl ", "admin@nexus.cl, otro@nexus.cl"),
    ).toBe(true);
  });

  it("rechaza correos fuera de la lista y lista vacía", () => {
    expect(isDrostigAdminEmail("agente@nexus.cl", "admin@nexus.cl")).toBe(false);
    expect(isDrostigAdminEmail("admin@nexus.cl", "")).toBe(false);
    expect(isDrostigAdminEmail(null, "admin@nexus.cl")).toBe(false);
  });
});

describe("isReservationOverdue", () => {
  const now = Date.parse("2026-12-29T15:00:00.000Z");

  it("marca vencida solo una reserva PENDING pasada de su SLA", () => {
    expect(
      isReservationOverdue("PENDING", "2026-12-29T14:59:00.000Z", now),
    ).toBe(true);
    expect(
      isReservationOverdue("PENDING", "2026-12-29T15:01:00.000Z", now),
    ).toBe(false);
    expect(
      isReservationOverdue("RESERVED", "2026-12-29T14:00:00.000Z", now),
    ).toBe(false);
    expect(isReservationOverdue("PENDING", null, now)).toBe(false);
  });
});

describe("validaciones del panel Admin", () => {
  it("acepta solo decisiones KYC conocidas", () => {
    expect(isKycDecision("verified")).toBe(true);
    expect(isKycDecision("rejected")).toBe(true);
    expect(isKycDecision("submitted")).toBe(false);
  });

  it("acepta solo resoluciones de cancelación conocidas", () => {
    expect(isReservationResolution("REFUND")).toBe(true);
    expect(isReservationResolution("STORE_CREDIT")).toBe(true);
    expect(isReservationResolution("OTHER")).toBe(true);
    expect(isReservationResolution("refund")).toBe(false);
  });

  it("acorta el sub_order_id opaco para mostrarlo sin exponer todo", () => {
    expect(shortSubOrderId("12345678-abcd-ef00-1111-222233334444")).toBe(
      "12345678",
    );
    expect(shortSubOrderId("abc")).toBe("ABC");
    expect(shortSubOrderId(null)).toBe("—");
  });
});
