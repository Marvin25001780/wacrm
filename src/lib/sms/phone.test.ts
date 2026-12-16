import { describe, expect, it } from "vitest";

import {
  isValidSmsPhone,
  normalizeSmsPhone,
  smsDigits,
  toSmsE164,
} from "./phone";

describe("normalizeSmsPhone", () => {
  it("respeta un número que ya viene en E.164", () => {
    expect(normalizeSmsPhone("+584141234567")).toBe("+584141234567");
  });

  it("convierte el formato local venezolano con 0 de trunk", () => {
    expect(normalizeSmsPhone("04141234567")).toBe("+584141234567");
    expect(normalizeSmsPhone("0414-123.4567")).toBe("+584141234567");
    expect(normalizeSmsPhone("(0414) 123 4567")).toBe("+584141234567");
  });

  it("convierte 10 dígitos locales sin país", () => {
    expect(normalizeSmsPhone("4141234567")).toBe("+584141234567");
  });

  it("reconoce un número que ya trae 58", () => {
    expect(normalizeSmsPhone("584141234567")).toBe("+584141234567");
  });

  it("trata 00 como prefijo internacional", () => {
    expect(normalizeSmsPhone("00584141234567")).toBe("+584141234567");
    expect(normalizeSmsPhone("+00584141234567")).toBe("+584141234567");
  });

  it("corrige números guardados con + y 0 de trunk (p. ej. +04222433946)", () => {
    expect(normalizeSmsPhone("+04222433946")).toBe("+584222433946");
    expect(normalizeSmsPhone("+0414-123.4567")).toBe("+584141234567");
  });

  it("quita el 0 de trunk cuando el número trae 58 y luego 0", () => {
    expect(normalizeSmsPhone("+58 0414 1234567")).toBe("+584141234567");
    expect(normalizeSmsPhone("5804141234567")).toBe("+584141234567");
  });

  it("no toca números de otros países con +", () => {
    expect(normalizeSmsPhone("+12015550123")).toBe("+12015550123");
    expect(normalizeSmsPhone("12015550123")).toBe("+12015550123");
  });

  it("devuelve vacío cuando no hay dígitos", () => {
    expect(normalizeSmsPhone("")).toBe("");
    expect(normalizeSmsPhone(null)).toBe("");
    expect(normalizeSmsPhone("sin número")).toBe("");
  });
});

describe("isValidSmsPhone", () => {
  it("acepta números normalizados", () => {
    expect(isValidSmsPhone("+584141234567")).toBe(true);
  });

  it("rechaza formatos locales y basura", () => {
    expect(isValidSmsPhone("04141234567")).toBe(false);
    expect(isValidSmsPhone("+123")).toBe(false);
    expect(isValidSmsPhone("")).toBe(false);
  });
});

describe("toSmsE164", () => {
  it("normaliza y valida de una vez", () => {
    expect(toSmsE164("0414-1234567")).toBe("+584141234567");
    expect(toSmsE164("123")).toBeNull();
    expect(toSmsE164(null)).toBeNull();
  });
});

describe("smsDigits", () => {
  it("deja solo dígitos", () => {
    expect(smsDigits("+58 414-123 4567")).toBe("584141234567");
  });
});
