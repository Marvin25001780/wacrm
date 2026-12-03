import { describe, expect, it } from "vitest";

import {
  bankFingerprintBase,
  matchBankMovement,
  normalizeBankReference,
  parseBankAmount,
  parseBankDate,
  parseBankSheet,
  type BankMovementDraft,
  type BankReceiptCandidate,
} from "./bank-reconciliation";

function movement(
  overrides: Partial<BankMovementDraft> = {}
): BankMovementDraft {
  return {
    movementDate: "2026-11-30",
    reference: "001-234",
    amount: 100,
    currency: "USD",
    description: null,
    raw: {},
    ...overrides,
  };
}

function receipt(
  overrides: Partial<BankReceiptCandidate> = {}
): BankReceiptCandidate {
  return {
    id: "receipt-1",
    debtor_id: "debtor-1",
    amount: 100,
    reference: "001234",
    paid_at: "2026-11-30",
    status: "pending",
    ...overrides,
  };
}

describe("normalizeBankReference", () => {
  it("ignora guiones, espacios y mayúsculas", () => {
    expect(normalizeBankReference(" ref. 001-234 ")).toBe("REF001234");
    expect(normalizeBankReference("001234")).toBe("001234");
    expect(normalizeBankReference(null)).toBe("");
  });
});

describe("parseBankAmount", () => {
  it("lee formato venezolano e internacional", () => {
    expect(parseBankAmount("1.234,56")).toBe(1234.56);
    expect(parseBankAmount("1,234.56")).toBe(1234.56);
    expect(parseBankAmount("1.234")).toBe(1234);
    expect(parseBankAmount("12,50")).toBe(12.5);
    expect(parseBankAmount("$ 250,00")).toBe(250);
  });

  it("rechaza vacíos y texto sin número", () => {
    expect(parseBankAmount("")).toBeNull();
    expect(parseBankAmount("N/A")).toBeNull();
  });

  it("conserva el signo para descartar débitos después", () => {
    expect(parseBankAmount("-150,00")).toBe(-150);
    expect(parseBankAmount("(150,00)")).toBe(-150);
  });
});

describe("parseBankDate", () => {
  it("acepta ISO, día/mes/año y año/mes/día", () => {
    expect(parseBankDate("2026-11-30")).toBe("2026-11-30");
    expect(parseBankDate("30/11/2026")).toBe("2026-11-30");
    expect(parseBankDate("30-11-26")).toBe("2026-11-30");
    expect(parseBankDate("2026/11/30")).toBe("2026-11-30");
  });

  it("detecta mes primero cuando el día no puede ser mes", () => {
    expect(parseBankDate("11/30/2026")).toBe("2026-11-30");
  });

  it("rechaza fechas imposibles", () => {
    expect(parseBankDate("31/02/2026")).toBeNull();
    expect(parseBankDate("")).toBeNull();
  });
});

describe("parseBankSheet", () => {
  it("detecta columnas y descarta débitos y filas vacías", () => {
    const parsed = parseBankSheet([
      {
        Fecha: "30/11/2026",
        Referencia: "001-234",
        Crédito: "1.000,00",
        Descripción: "Pago cliente",
      },
      {
        Fecha: "30/11/2026",
        Referencia: "001-999",
        Crédito: "-50,00",
        Descripción: "Nota débito",
      },
      {
        Fecha: "",
        Referencia: "001-000",
        Crédito: "100,00",
        Descripción: "Sin fecha",
      },
    ]);

    expect(parsed.columns.date).toBe("Fecha");
    expect(parsed.columns.amount).toBe("Crédito");
    expect(parsed.movements).toHaveLength(1);
    expect(parsed.movements[0]).toMatchObject({
      movementDate: "2026-11-30",
      reference: "001-234",
      amount: 1000,
      currency: "USD",
    });
    expect(parsed.skipped).toBe(2);
  });

  it("falla con un mensaje útil si no hay fecha o monto", () => {
    expect(() => parseBankSheet([{ Cliente: "José" }])).toThrow(
      /No se encontraron columnas de fecha y monto/
    );
  });
});

describe("matchBankMovement", () => {
  it("marca matched con una única coincidencia", () => {
    const match = matchBankMovement(movement(), [receipt()]);
    expect(match.status).toBe("matched");
    expect(match.receiptId).toBe("receipt-1");
  });

  it("tolera diferencias de formato en la referencia y centavos", () => {
    const match = matchBankMovement(movement({ reference: " 001 234 " }), [
      receipt({ reference: "001-234", amount: 100.01 }),
    ]);
    expect(match.status).toBe("matched");
  });

  it("marca ambiguous si hay dos comprobantes pendientes", () => {
    const match = matchBankMovement(movement(), [
      receipt({ id: "a" }),
      receipt({ id: "b" }),
    ]);
    expect(match.status).toBe("ambiguous");
    expect(match.matchedReceiptIds).toEqual(["a", "b"]);
  });

  it("marca duplicate si el pago ya fue aprobado", () => {
    const match = matchBankMovement(movement(), [
      receipt({ id: "ok", status: "approved" }),
    ]);
    expect(match.status).toBe("duplicate");
    expect(match.receiptId).toBe("ok");
  });

  it("ignora comprobantes fuera de la ventana de fechas", () => {
    const match = matchBankMovement(movement(), [
      receipt({ paid_at: "2026-11-01" }),
    ]);
    expect(match.status).toBe("pending");
  });

  it("no concilia sin referencia", () => {
    const match = matchBankMovement(movement({ reference: null }), [receipt()]);
    expect(match.status).toBe("pending");
    expect(match.note).toMatch(/Sin referencia/);
  });
});

describe("bankFingerprintBase", () => {
  it("es estable ante formato de referencia y banco", () => {
    const first = bankFingerprintBase({
      bank: "Banesco",
      movementDate: "2026-11-30",
      reference: "001-234",
      amount: 100,
    });
    const second = bankFingerprintBase({
      bank: " BANESCO ",
      movementDate: "2026-11-30",
      reference: "001234",
      amount: 100,
    });
    expect(first).toBe(second);
  });

  it("usa la descripción cuando no hay referencia", () => {
    const first = bankFingerprintBase({
      bank: "Banesco",
      movementDate: "2026-11-30",
      reference: null,
      amount: 100,
      description: "Pago José",
    });
    const second = bankFingerprintBase({
      bank: "Banesco",
      movementDate: "2026-11-30",
      reference: null,
      amount: 100,
      description: "Pago Pedro",
    });
    expect(first).not.toBe(second);
  });

  it("mantiene la huella histórica de los movimientos en USD", () => {
    const base = bankFingerprintBase({
      bank: "Banesco",
      movementDate: "2026-11-30",
      reference: "001234",
      amount: 100,
    });
    const explicit = bankFingerprintBase({
      bank: "Banesco",
      movementDate: "2026-11-30",
      reference: "001234",
      amount: 100,
      currency: "USD",
    });
    expect(explicit).toBe(base);
  });

  it("separa un movimiento en bolívares del mismo monto en dólares", () => {
    const usd = bankFingerprintBase({
      bank: "Banesco",
      movementDate: "2026-11-30",
      reference: "001234",
      amount: 100,
    });
    const ves = bankFingerprintBase({
      bank: "Banesco",
      movementDate: "2026-11-30",
      reference: "001234",
      amount: 100,
      currency: "VES",
    });
    expect(ves).not.toBe(usd);
  });
});
