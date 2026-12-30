// ============================================================
// Drostig · helpers puros del panel de Admin maestro
//
// El Admin de Drostig es un rol de PLATAFORMA, no un rol del CRM:
// se identifica por correo en la variable de entorno
// `DROSTIG_ADMIN_EMAILS` (lista separada por comas). Si la
// variable está vacía nadie puede aprobar listings, lo que es el
// comportamiento seguro por defecto.
// ============================================================

export function parseAdminEmails(
  raw: string | null | undefined,
): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  for (const part of raw.split(/[\s,;]+/)) {
    const email = part.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+$/.test(email)) continue;
    seen.add(email);
  }
  return Array.from(seen);
}

export function isDrostigAdminEmail(
  email: string | null | undefined,
  raw: string | null | undefined = process.env.DROSTIG_ADMIN_EMAILS,
): boolean {
  if (!email) return false;
  const normalized = email.trim().toLowerCase();
  if (!normalized) return false;
  return parseAdminEmails(raw).includes(normalized);
}

export function isReservationOverdue(
  status: string,
  slaDeadline: string | null | undefined,
  now: number = Date.now(),
): boolean {
  if (status !== "PENDING" || !slaDeadline) return false;
  const deadline = Date.parse(slaDeadline);
  return Number.isFinite(deadline) && deadline < now;
}

export const RESERVATION_STATUS_LABELS: Record<string, string> = {
  PENDING: "Por confirmar",
  RESERVED: "Stock reservado",
  OUT_OF_STOCK: "Sin stock informado",
  CANCELLED: "Cancelada",
  DISPATCHED: "Despachada",
};

export const KYC_STATUS_LABELS: Record<string, string> = {
  pending: "Pendiente",
  submitted: "Enviado",
  verified: "Verificado",
  rejected: "Rechazado",
};

export const RESOLUTION_LABELS: Record<string, string> = {
  REFUND: "Reembolso",
  STORE_CREDIT: "Saldo a favor",
  OTHER: "Otro",
};

export type KycDecision = "verified" | "rejected";

export function isKycDecision(value: unknown): value is KycDecision {
  return value === "verified" || value === "rejected";
}

export type ReservationResolution = "REFUND" | "STORE_CREDIT" | "OTHER";

export function isReservationResolution(
  value: unknown,
): value is ReservationResolution {
  return value === "REFUND" || value === "STORE_CREDIT" || value === "OTHER";
}

/** Etiqueta corta y legible del sub_order_id opaco. */
export function shortSubOrderId(value: string | null | undefined): string {
  if (!value) return "—";
  return value.length > 8 ? value.slice(0, 8).toUpperCase() : value.toUpperCase();
}
