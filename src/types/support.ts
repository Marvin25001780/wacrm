// ============================================================
// Mesa de ayuda — tipos y catálogos (migración 149).
// ============================================================

export type SupportTicketStatus =
  | "open"
  | "in_progress"
  | "waiting"
  | "resolved"
  | "closed";

export type SupportTicketPriority = "low" | "normal" | "high" | "urgent";

export interface SupportTicket {
  id: string;
  account_id: string;
  ticket_number: number;
  subject: string;
  description: string | null;
  status: SupportTicketStatus;
  priority: SupportTicketPriority;
  category: string | null;
  contact_id: string | null;
  organization_id: string | null;
  requester_name: string | null;
  requester_email: string | null;
  requester_phone: string | null;
  /** 150 — cédula del solicitante cuando el ticket es manual. */
  requester_document: string | null;
  assignee_id: string | null;
  created_by: string | null;
  resolved_at: string | null;
  closed_at: string | null;
  last_message_at: string;
  created_at: string;
  updated_at: string;
}

export interface SupportTicketMessage {
  id: string;
  account_id: string;
  ticket_id: string;
  author_id: string | null;
  body: string;
  is_internal: boolean;
  created_at: string;
}

export const SUPPORT_STATUSES: {
  value: SupportTicketStatus;
  label: string;
  className: string;
}[] = [
  {
    value: "open",
    label: "Abierto",
    className: "border-sky-500/40 bg-sky-500/10 text-info",
  },
  {
    value: "in_progress",
    label: "En proceso",
    className: "border-amber-500/40 bg-amber-500/10 text-warning",
  },
  {
    value: "waiting",
    label: "En espera",
    className: "border-violet-500/40 bg-violet-500/10 text-violet-600 dark:text-violet-400",
  },
  {
    value: "resolved",
    label: "Resuelto",
    className: "border-emerald-500/40 bg-emerald-500/10 text-success",
  },
  {
    value: "closed",
    label: "Cerrado",
    className: "border-border bg-muted text-muted-foreground",
  },
];

export const SUPPORT_PRIORITIES: {
  value: SupportTicketPriority;
  label: string;
  className: string;
}[] = [
  {
    value: "low",
    label: "Baja",
    className: "border-border bg-muted text-muted-foreground",
  },
  {
    value: "normal",
    label: "Normal",
    className: "border-sky-500/40 bg-sky-500/10 text-info",
  },
  {
    value: "high",
    label: "Alta",
    className: "border-amber-500/40 bg-amber-500/10 text-warning",
  },
  {
    value: "urgent",
    label: "Urgente",
    className: "border-destructive/40 bg-destructive/10 text-destructive",
  },
];

export function supportStatusLabel(value?: string | null): string {
  return SUPPORT_STATUSES.find((s) => s.value === value)?.label ?? "Abierto";
}

export function supportStatusStyle(value?: string | null): string {
  return (
    SUPPORT_STATUSES.find((s) => s.value === value)?.className ??
    SUPPORT_STATUSES[0].className
  );
}

export function supportPriorityLabel(value?: string | null): string {
  return SUPPORT_PRIORITIES.find((p) => p.value === value)?.label ?? "Normal";
}

export function supportPriorityStyle(value?: string | null): string {
  return (
    SUPPORT_PRIORITIES.find((p) => p.value === value)?.className ??
    SUPPORT_PRIORITIES[1].className
  );
}

/** Referencia legible: SOP-000123. */
export function ticketReference(ticketNumber: number): string {
  return `SOP-${String(ticketNumber).padStart(6, "0")}`;
}

/** Un ticket resuelto o cerrado ya no se atiende. */
export function isTicketOpen(ticket: Pick<SupportTicket, "status">): boolean {
  return ticket.status !== "resolved" && ticket.status !== "closed";
}
