import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";

import { verifySmsgateSignature } from "./webhook-signature";

const SECRET = "clave-firma";
const NOW = 1_700_000_000;

function sign(body: string, timestamp: string, secret = SECRET): string {
  return createHmac("sha256", secret).update(body + timestamp).digest("hex");
}

describe("verifySmsgateSignature", () => {
  const body = JSON.stringify({ event: "sms:received", payload: { message: "Hola" } });
  const timestamp = String(NOW);

  it("acepta una firma válida y fresca", () => {
    expect(
      verifySmsgateSignature(
        body,
        sign(body, timestamp),
        timestamp,
        SECRET,
        NOW,
      ),
    ).toBe(true);
  });

  it("acepta el prefijo opcional sha256= y hex en mayúsculas", () => {
    const sig = sign(body, timestamp).toUpperCase();
    expect(
      verifySmsgateSignature(body, `sha256=${sig}`, timestamp, SECRET, NOW),
    ).toBe(true);
  });

  it("rechaza una firma con secreto incorrecto", () => {
    expect(
      verifySmsgateSignature(
        body,
        sign(body, timestamp, "otro-secreto"),
        timestamp,
        SECRET,
        NOW,
      ),
    ).toBe(false);
  });

  it("rechaza si el cuerpo fue alterado", () => {
    expect(
      verifySmsgateSignature(
        `${body} `,
        sign(body, timestamp),
        timestamp,
        SECRET,
        NOW,
      ),
    ).toBe(false);
  });

  it("rechaza timestamps fuera de ±5 minutos", () => {
    const oldTimestamp = String(NOW - 301);
    expect(
      verifySmsgateSignature(
        body,
        sign(body, oldTimestamp),
        oldTimestamp,
        SECRET,
        NOW,
      ),
    ).toBe(false);

    const futureTimestamp = String(NOW + 301);
    expect(
      verifySmsgateSignature(
        body,
        sign(body, futureTimestamp),
        futureTimestamp,
        SECRET,
        NOW,
      ),
    ).toBe(false);

    const edgeTimestamp = String(NOW - 300);
    expect(
      verifySmsgateSignature(
        body,
        sign(body, edgeTimestamp),
        edgeTimestamp,
        SECRET,
        NOW,
      ),
    ).toBe(true);
  });

  it("falla cerrado si faltan headers o secreto", () => {
    expect(verifySmsgateSignature(body, null, timestamp, SECRET, NOW)).toBe(false);
    expect(verifySmsgateSignature(body, sign(body, timestamp), null, SECRET, NOW)).toBe(false);
    expect(verifySmsgateSignature(body, sign(body, timestamp), "no-numero", SECRET, NOW)).toBe(false);
    expect(verifySmsgateSignature(body, sign(body, timestamp), timestamp, "", NOW)).toBe(false);
  });
});
