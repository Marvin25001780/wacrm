import { describe, expect, it } from "vitest";

import { atcAlerts, normalizeAtcContext } from "./context";

describe("contexto ATC", () => {
  it("descarta respuestas que no son objetos", () => {
    expect(normalizeAtcContext(null)).toBeNull();
    expect(normalizeAtcContext(["x"])).toBeNull();
    expect(normalizeAtcContext("texto")).toBeNull();
  });

  it("normaliza conteos y banderas sin confiar en la RPC", () => {
    expect(
      normalizeAtcContext({
        contact_id: "c-1",
        document: "V-12345678",
        reopen_count: "2",
        same_issue_closed: "3",
        reopened_48h: true,
        issue: "  ",
      }),
    ).toMatchObject({
      contact_id: "c-1",
      document: "V-12345678",
      reopen_count: 2,
      same_issue_closed: 3,
      reopened_48h: true,
      recurrent_15_30d: false,
      issue: null,
    });
  });

  it("prioriza la reapertura de 48 h como alerta urgente", () => {
    const alerts = atcAlerts({
      contact_id: "c-1",
      channel: "whatsapp",
      document: null,
      issue: "Pago no aplicado",
      reopen_count: 1,
      previous_closed_at: null,
      reopened_48h: true,
      recurrent_15_30d: false,
      same_issue_closed: 0,
    });

    expect(alerts[0]).toMatchObject({
      id: "reopened-48h",
      tone: "danger",
    });
    expect(alerts.map((a) => a.id)).not.toContain("reopened");
  });

  it("explica la reincidencia con el motivo tipificado", () => {
    const alerts = atcAlerts({
      contact_id: "c-1",
      channel: "webchat",
      document: "V-1",
      issue: "Pago no aplicado",
      reopen_count: 0,
      previous_closed_at: null,
      reopened_48h: false,
      recurrent_15_30d: true,
      same_issue_closed: 2,
    });

    expect(alerts).toEqual([
      expect.objectContaining({
        id: "recurrent-15-30d",
        tone: "warning",
        detail: expect.stringContaining("Pago no aplicado"),
      }),
      expect.objectContaining({
        id: "same-issue",
        detail: expect.stringContaining("2 cierres"),
      }),
    ]);
  });

  it("no inventa alertas cuando no hay historial", () => {
    expect(
      atcAlerts({
        contact_id: "c-1",
        channel: "whatsapp",
        document: "V-1",
        issue: null,
        reopen_count: 0,
        previous_closed_at: null,
        reopened_48h: false,
        recurrent_15_30d: false,
        same_issue_closed: 0,
      }),
    ).toEqual([]);
  });
});
