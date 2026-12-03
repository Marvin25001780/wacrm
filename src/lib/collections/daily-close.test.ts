import { describe, expect, it } from "vitest";

import {
  isValidIsoDate,
  movementStatusLabel,
  operatingDayRange,
  summarizeDailyClose,
} from "./daily-close";

describe("isValidIsoDate", () => {
  it("acepta días reales y rechaza formatos o fechas imposibles", () => {
    expect(isValidIsoDate("2026-12-02")).toBe(true);
    expect(isValidIsoDate("2026-02-31")).toBe(false);
    expect(isValidIsoDate("2026-2-1")).toBe(false);
    expect(isValidIsoDate("hoy")).toBe(false);
  });
});

describe("operatingDayRange", () => {
  it("corta el día en hora de Venezuela (UTC-4)", () => {
    expect(operatingDayRange("2026-12-02")).toEqual({
      startIso: "2026-12-02T04:00:00.000Z",
      endIso: "2026-12-03T04:00:00.000Z",
    });
  });

  it("cruza fin de mes sin saltarse días", () => {
    expect(operatingDayRange("2026-12-31").endIso).toBe(
      "2027-01-01T04:00:00.000Z",
    );
  });
});

describe("summarizeDailyClose", () => {
  it("suma pagos, separa métodos y gestores, y cuenta bolívares", () => {
    const totals = summarizeDailyClose({
      payments: [
        {
          id: "p1",
          debtor_id: "d1",
          amount: 100,
          paid_at: "2026-12-02",
          method: "transfer",
          source: "manual",
          created_by: "u1",
          agent_name: "Ana",
        },
        {
          id: "p2",
          debtor_id: "d2",
          amount: 50.5,
          paid_at: "2026-12-02",
          method: "cash",
          source: "link",
          created_by: "u1",
          agent_name: "Ana",
        },
      ],
      receipts: [
        {
          id: "r1",
          debtor_id: "d1",
          amount: 20,
          amount_original: 900,
          currency: "VES",
          exchange_rate: 45,
        },
        {
          id: "r2",
          debtor_id: "d2",
          amount: 10,
          currency: "USD",
        },
      ],
      movements: [
        { status: "pending" },
        { status: "ambiguous" },
        { status: "approved" },
        { status: "error" },
      ],
      pendingReceipts: 3,
    });

    expect(totals.totalUsd).toBe(150.5);
    expect(totals.payments).toBe(2);
    expect(totals.bsCollected).toBe(900);
    expect(totals.bsUsdEquivalent).toBe(20);
    expect(totals.receiptsVes).toBe(1);
    expect(totals.receiptsUsd).toBe(1);
    expect(totals.pendingReceipts).toBe(3);
    expect(totals.pendingMovements).toBe(3);
    expect(totals.movements).toBe(4);

    expect(totals.byAgent).toEqual([
      { key: "u1", label: "Ana", count: 2, amount: 150.5 },
    ]);
    expect(totals.bySource.map((row) => row.label)).toEqual([
      "Manual",
      "Comprobante",
    ]);
    expect(totals.byMethod.map((row) => row.label)).toEqual([
      "Transferencia",
      "Efectivo",
    ]);
  });

  it("no inventa bolívares si no hay comprobantes en VES", () => {
    const totals = summarizeDailyClose({
      payments: [],
      receipts: [],
      movements: [],
      pendingReceipts: 0,
    });
    expect(totals.bsCollected).toBe(0);
    expect(totals.receiptsVes).toBe(0);
    expect(totals.byMethod).toEqual([]);
  });
});

describe("movementStatusLabel", () => {
  it("traduce los estados y deja pasar los desconocidos", () => {
    expect(movementStatusLabel("pending")).toBe("Pendiente");
    expect(movementStatusLabel("raro")).toBe("raro");
  });
});
