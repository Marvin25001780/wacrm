// ============================================================
// Contexto ATC de un hilo (migración 150).
//
// La RPC `atc_conversation_context` devuelve las señales que el
// agente necesita antes de responder: reapertura reciente,
// reincidencia por el mismo motivo y cédula del contacto. Aquí se
// normaliza la respuesta y se traduce a alertas legibles.
// ============================================================

export interface AtcConversationContext {
  contact_id: string | null;
  channel: string | null;
  document: string | null;
  /** Motivo/fallo que se usa para comparar reincidencias. */
  issue: string | null;
  reopen_count: number;
  previous_closed_at: string | null;
  reopened_48h: boolean;
  recurrent_15_30d: boolean;
  same_issue_closed: number;
}

export type AtcAlertTone = "danger" | "warning" | "info";

export interface AtcAlert {
  id: string;
  title: string;
  detail: string;
  tone: AtcAlertTone;
}

const asString = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value : null;

const asBoolean = (value: unknown): boolean => value === true;

const asCount = (value: unknown): number => {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
};

/** Normaliza la respuesta JSONB de la RPC sin confiar en su forma. */
export function normalizeAtcContext(
  value: unknown,
): AtcConversationContext | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const raw = value as Record<string, unknown>;
  return {
    contact_id: asString(raw.contact_id),
    channel: asString(raw.channel),
    document: asString(raw.document),
    issue: asString(raw.issue),
    reopen_count: asCount(raw.reopen_count),
    previous_closed_at: asString(raw.previous_closed_at),
    reopened_48h: asBoolean(raw.reopened_48h),
    recurrent_15_30d: asBoolean(raw.recurrent_15_30d),
    same_issue_closed: asCount(raw.same_issue_closed),
  };
}

function plural(count: number, singular: string, pluralForm: string): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

/**
 * Alertas para la ficha 360. El orden es el de urgencia: primero la
 * reapertura reciente, luego la reincidencia y al final el historial.
 */
export function atcAlerts(
  context: AtcConversationContext | null,
): AtcAlert[] {
  if (!context) return [];

  const alerts: AtcAlert[] = [];

  if (context.reopened_48h) {
    alerts.push({
      id: "reopened-48h",
      title: "Reapertura menor a 48 h",
      detail:
        "Este contacto volvió a escribir después de un cierre reciente. Revise el caso anterior antes de responder.",
      tone: "danger",
    });
  } else if (context.reopen_count > 0) {
    alerts.push({
      id: "reopened",
      title: "Hilo reabierto",
      detail: `${plural(context.reopen_count, "reapertura registrada", "reaperturas registradas")} en este hilo.`,
      tone: "info",
    });
  }

  if (context.recurrent_15_30d) {
    alerts.push({
      id: "recurrent-15-30d",
      title: "Reincidencia de 15 a 30 días",
      detail: context.issue
        ? `Ya hubo un caso cerrado por “${context.issue}” en ese período.`
        : "Ya hubo un caso cerrado en ese período.",
      tone: "warning",
    });
  }

  if (context.same_issue_closed > 0) {
    alerts.push({
      id: "same-issue",
      title: "Casos previos por el mismo motivo",
      detail: context.issue
        ? `${plural(context.same_issue_closed, "cierre", "cierres")} en 30 días por “${context.issue}”.`
        : `${plural(context.same_issue_closed, "cierre", "cierres")} en los últimos 30 días.`,
      tone: "info",
    });
  }

  return alerts;
}
