// ============================================================
// Estados del módulo ATC y Soporte (migración 150).
//
// Una sola fuente para la bandeja, los filtros y el menú del hilo.
// `closed` se guarda así en la base porque las métricas ya miden el
// cierre con `closed_at`; en pantalla se llama "Resuelto".
// ============================================================

import type { ConversationStatus } from "@/types";

export interface AtcStatusMeta {
  value: ConversationStatus;
  label: string;
  /** Para filtros: "Abiertas", "En espera", "Resueltas"... */
  pluralLabel: string;
  /** Punto de color en listas compactas. */
  dotClass: string;
  /** Color de texto en menús y encabezados. */
  textClass: string;
  /** Explicación breve para títulos y menús. */
  hint: string;
}

export const ATC_STATUS_META: Record<ConversationStatus, AtcStatusMeta> = {
  open: {
    value: "open",
    label: "Abierto",
    pluralLabel: "Abiertas",
    dotClass: "bg-primary",
    textClass: "text-primary",
    hint: "El contacto espera o mantiene una conversación activa.",
  },
  pending: {
    value: "pending",
    label: "En espera",
    pluralLabel: "En espera",
    dotClass: "bg-amber-500",
    textClass: "text-warning",
    hint: "El agente respondió y espera la respuesta del contacto.",
  },
  escalated: {
    value: "escalated",
    label: "Escalado",
    pluralLabel: "Escaladas",
    dotClass: "bg-violet-500",
    textClass: "text-violet-600 dark:text-violet-400",
    hint: "El caso pasó a otra cola: pagos, N2 o supervisión.",
  },
  snoozed: {
    value: "snoozed",
    label: "Pospuesto",
    pluralLabel: "Pospuestas",
    dotClass: "bg-sky-500",
    textClass: "text-info",
    hint: "Marca el hilo como pospuesto por 24 horas.",
  },
  closed: {
    value: "closed",
    label: "Resuelto",
    pluralLabel: "Resueltas",
    dotClass: "bg-muted-foreground",
    textClass: "text-muted-foreground",
    hint: "Caso cerrado con su motivo de tipificación.",
  },
};

/** Orden del menú de estado: del trabajo activo al cerrado. */
export const ATC_STATUS_OPTIONS: AtcStatusMeta[] = [
  ATC_STATUS_META.open,
  ATC_STATUS_META.pending,
  ATC_STATUS_META.escalated,
  ATC_STATUS_META.snoozed,
  ATC_STATUS_META.closed,
];

/**
 * Metadatos de un estado. Tolera valores inesperados (una fila vieja
 * o un canal que todavía no migró) sin romper la bandeja.
 */
export function atcStatusMeta(
  status: ConversationStatus | string | null | undefined,
): AtcStatusMeta {
  if (status && status in ATC_STATUS_META) {
    return ATC_STATUS_META[status as ConversationStatus];
  }
  return ATC_STATUS_META.open;
}
