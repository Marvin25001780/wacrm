import { describe, expect, it } from "vitest";

import {
  formatRate,
  moneyPrimaryLabel,
  moneySecondaryLabel,
  pickExchangeRate,
  rateSourceLabel,
  vesToUsd,
} from "./exchange";

const RATES = [
  { rate_date: "2026-11-27", rate: "36.50", source: "bcv" },
  { rate_date: "2026-11-30", rate: 38.25, source: "bcv" },
  { rate_date: "2026-12-01", rate: 39.1, source: "manual" },
];

describe("pickExchangeRate", () => {
  it("usa la última tasa del día o la anterior", () => {
    expect(pickExchangeRate(RATES, "2026-12-01")?.rate).toBe(39.1);
    expect(pickExchangeRate(RATES, "2026-11-30")?.rate).toBe(38.25);
    expect(pickExchangeRate(RATES, "2026-11-29")?.rate).toBe(36.5);
  });

  it("si no hay tasa anterior, usa la más reciente registrada", () => {
    expect(pickExchangeRate(RATES, "2026-01-01")?.rate_date).toBe("2026-12-01");
  });

  it("ignora tasas inválidas y devuelve null si no queda ninguna", () => {
    expect(
      pickExchangeRate(
        [
          { rate_date: "2026-12-01", rate: 0 },
          { rate_date: "2026-11-30", rate: "no" },
        ],
        "2026-12-01",
      ),
    ).toBeNull();
  });
});

describe("formatRate y rateSourceLabel", () => {
  it("formatea la tasa con coma decimal", () => {
    expect(formatRate(39.1)).toBe("39,10");
    expect(formatRate("36.5050")).toBe("36,505");
  });

  it("no inventa una tasa cuando falta", () => {
    expect(formatRate(null)).toBe("—");
    expect(formatRate(0)).toBe("—");
  });

  it("nombra la fuente real", () => {
    expect(rateSourceLabel("bcv")).toBe("BCV");
    expect(rateSourceLabel("manual")).toBe("Manual");
    expect(rateSourceLabel(null)).toBe("Sin fuente");
  });
});

describe("moneyPrimaryLabel", () => {
  it("muestra el monto en dólares cuando el pago fue en USD", () => {
    expect(moneyPrimaryLabel({ amount: 100, currency: "USD" })).toBe(
      "USD\u00a0100,00",
    );
  });

  it("muestra lo que el deudor pagó en bolívares", () => {
    expect(
      moneyPrimaryLabel({
        amount: 2.56,
        currency: "VES",
        amount_original: 100,
        exchange_rate: 39.1,
      }),
    ).toBe("Bs 100,00");
  });
});

describe("moneySecondaryLabel", () => {
  it("no añade nada para pagos en dólares", () => {
    expect(moneySecondaryLabel({ amount: 100, currency: "USD" })).toBeNull();
  });

  it("muestra el equivalente en USD y la tasa aplicada", () => {
    expect(
      moneySecondaryLabel({
        amount: 2.56,
        currency: "VES",
        amount_original: 100,
        exchange_rate: 39.1,
      }),
    ).toBe("USD\u00a02,56 · tasa 39,10");
  });

  it("avisa si el comprobante en VES no tiene tasa", () => {
    expect(
      moneySecondaryLabel({ amount: 2.56, currency: "VES", exchange_rate: null }),
    ).toBe("Sin tasa aplicada");
  });
});

describe("vesToUsd", () => {
  it("convierte con la tasa y redondea a centavos", () => {
    expect(vesToUsd(1000, 39.1)).toBe(25.58);
    expect(vesToUsd(39.1, 39.1)).toBe(1);
  });

  it("devuelve null sin monto o sin tasa válida", () => {
    expect(vesToUsd(0, 39.1)).toBeNull();
    expect(vesToUsd(1000, 0)).toBeNull();
    expect(vesToUsd(1000, null)).toBeNull();
  });
});
