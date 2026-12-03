import { describe, expect, it } from "vitest";

import {
  normalizeVoidReason,
  paymentReceiptId,
  VOID_REASON_MAX,
} from "./corrections";

describe("normalizeVoidReason", () => {
  it("exige un motivo con contenido", () => {
    expect(normalizeVoidReason("")).toBeNull();
    expect(normalizeVoidReason("   ")).toBeNull();
    expect(normalizeVoidReason("mal")).toBeNull();
    expect(normalizeVoidReason("error")).toBe("error");
  });

  it("compacta espacios y recorta al máximo", () => {
    expect(normalizeVoidReason("  monto   duplicado  ")).toBe("monto duplicado");
    expect(normalizeVoidReason("x".repeat(400))).toHaveLength(VOID_REASON_MAX);
  });
});

describe("paymentReceiptId", () => {
  it("usa el vínculo nuevo cuando existe", () => {
    expect(
      paymentReceiptId({
        receipt_id: "6f1f4c0e-6f6a-4a7b-9c1d-2f3e4a5b6c7d",
        source: "manual",
        notes: null,
      }),
    ).toBe("6f1f4c0e-6f6a-4a7b-9c1d-2f3e4a5b6c7d");
  });

  it("reconoce el formato histórico de notes", () => {
    expect(
      paymentReceiptId({
        receipt_id: null,
        source: "link",
        notes: "Comprobante 6F1F4C0E-6F6A-4A7B-9C1D-2F3E4A5B6C7D",
      }),
    ).toBe("6F1F4C0E-6F6A-4A7B-9C1D-2F3E4A5B6C7D");
  });

  it("no confunde un pago manual con un comprobante", () => {
    expect(
      paymentReceiptId({
        receipt_id: null,
        source: "manual",
        notes: "Comprobante 6f1f4c0e-6f6a-4a7b-9c1d-2f3e4a5b6c7d",
      }),
    ).toBeNull();
    expect(
      paymentReceiptId({ receipt_id: null, source: "link", notes: "otra cosa" }),
    ).toBeNull();
  });
});
