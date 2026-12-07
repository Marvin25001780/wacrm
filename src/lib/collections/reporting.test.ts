import { describe, expect, it } from "vitest";

import { agingMissesInstallments, hasReportData } from "./reporting";

const empty = {
  aging: null,
  recoveryRows: 0,
  promiseStatsRows: 0,
  debtors: 0,
  pendingInstallments: 0,
};

describe("presencia de datos en analítica de cobranza", () => {
  it("no declara datos cuando todo está vacío", () => {
    expect(hasReportData(empty)).toBe(false);
  });

  it("declara datos si el aging devolvió una fila aunque sea en cero", () => {
    expect(hasReportData({ ...empty, aging: { current: 0 } })).toBe(true);
  });

  it("declara datos si hay pagos aunque no haya saldo pendiente", () => {
    expect(hasReportData({ ...empty, recoveryRows: 3 })).toBe(true);
  });

  it("declara datos si hay deudores sin cuotas abiertas", () => {
    // El caso que hacía decir "Sin datos" a una cartera recién importada.
    expect(hasReportData({ ...empty, debtors: 9948 })).toBe(true);
  });

  it("declara datos si hay cuotas abiertas aunque el aging venga vacío", () => {
    expect(hasReportData({ ...empty, pendingInstallments: 120 })).toBe(true);
  });

  it("no inventa datos si los conteos fallaron", () => {
    expect(
      hasReportData({ ...empty, debtors: null, pendingInstallments: null }),
    ).toBe(false);
  });
});

describe("aging en cero con cuotas abiertas", () => {
  it("avisa cuando hay cuotas que el reporte no cuenta", () => {
    expect(agingMissesInstallments({ agingTotal: 0, pendingInstallments: 40 })).toBe(
      true,
    );
  });

  it("no avisa si el aging sí trae saldo", () => {
    expect(
      agingMissesInstallments({ agingTotal: 1500, pendingInstallments: 40 }),
    ).toBe(false);
  });

  it("no avisa si no hay cuotas abiertas", () => {
    expect(agingMissesInstallments({ agingTotal: 0, pendingInstallments: 0 })).toBe(
      false,
    );
  });
});
