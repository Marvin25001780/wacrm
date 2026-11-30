import { describe, expect, it } from "vitest";

import { creditCollectionPreview, igtfOf, round2 } from "./money";

describe("creditCollectionPreview", () => {
  it("suma el IGTF al efectivo recibido en una cuenta USD", () => {
    const preview = creditCollectionPreview(100, "USD");

    expect(preview.base).toBe(100);
    expect(preview.igtf).toBe(3);
    expect(preview.received).toBe(103);
    expect(preview.native).toBe(103);
  });

  it("no cobra IGTF si el negocio lo tiene desactivado", () => {
    const preview = creditCollectionPreview(100, "USD", {
      igtfEnabled: false,
    });

    expect(preview.igtf).toBe(0);
    expect(preview.received).toBe(100);
  });

  it("respeta una tasa de IGTF distinta", () => {
    const preview = creditCollectionPreview(50, "USD", { igtfRate: 2 });

    expect(preview.igtf).toBe(1);
    expect(preview.received).toBe(51);
  });

  it("convierte a bolívares sin IGTF en cuentas VES", () => {
    const preview = creditCollectionPreview(100, "VES", { rate: 40 });

    expect(preview.base).toBe(100);
    expect(preview.igtf).toBe(0);
    expect(preview.received).toBe(100);
    expect(preview.native).toBe(4000);
  });

  it("deja el total nativo en cero si falta la tasa", () => {
    const preview = creditCollectionPreview(100, "VES", { rate: 0 });

    expect(preview.native).toBe(0);
  });

  it("redondea el IGTF a dos decimales", () => {
    const preview = creditCollectionPreview(33.33, "USD");

    expect(preview.igtf).toBe(1);
    expect(preview.received).toBe(34.33);
  });

  it("no genera montos negativos", () => {
    const preview = creditCollectionPreview(-5, "USD");

    expect(preview.base).toBe(0);
    expect(preview.igtf).toBe(0);
    expect(preview.received).toBe(0);
  });
});

describe("igtfOf", () => {
  it("calcula el 3% por defecto", () => {
    expect(igtfOf(100)).toBe(3);
    expect(igtfOf(10)).toBe(0.3);
  });

  it("redondea como round2", () => {
    expect(igtfOf(33.33)).toBe(round2(33.33 * 0.03));
  });
});
