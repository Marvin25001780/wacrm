// ============================================================
// Portal del cliente — tipos y piezas puras (bloque 140).
//
// El deudor abre un enlace firmado y ve solo su información. El
// token en claro nunca se guarda: la base conserva su SHA-256 y el
// RPC público lo valida. Este archivo no toca la base ni el hash;
// solo define el contrato que comparten la API, la página pública y
// el diálogo del agente.
// ============================================================

/** Vigencia por defecto de un enlace recién generado. */
export const PORTAL_LINK_DAYS = 30;

/** Cuántos enlaces vigentes se conservan por deudor. */
export const MAX_ACTIVE_PORTAL_LINKS = 5;

/** 32 bytes en base64url = 43 caracteres. */
export const PORTAL_TOKEN_LENGTH = 43;

export type PortalFailureReason =
  | "not_found"
  | "revoked"
  | "expired"
  | "server_error";

export type PortalLinkState = "active" | "revoked" | "expired";

export interface PortalInstallment {
  number: number;
  due_date: string;
  total: number;
  paid_amount: number;
  balance: number;
  status: "pending" | "partial" | "paid" | "cancelled";
}

export interface PortalCredit {
  id: string;
  folio: string;
  product: string | null;
  total: number;
  balance: number;
  opened_at: string | null;
  installments: PortalInstallment[];
}

export interface PortalPayment {
  amount: number;
  paid_at: string;
  method: string | null;
  reference: string | null;
}

export interface PortalInstructions {
  enabled: boolean;
  bank_name: string | null;
  account_number: string | null;
  account_type: string | null;
  account_holder: string | null;
  holder_document: string | null;
  mobile_payment_phone: string | null;
  mobile_payment_bank: string | null;
  support_phone: string | null;
  notes: string | null;
}

/** Comprobante de una PTP aceptada desde el portal. */
export interface PortalAgreementAcceptance {
  acceptance_code: string;
  signer_name: string;
  accepted_at: string;
  agreement_hash: string;
}

/**
 * Una PTP visible en el portal. `agreement_text` viene congelado por
 * la base: es exactamente lo que el deudor acepta. Si `acceptance` es
 * nulo, el acuerdo sigue pendiente de firma.
 */
export interface PortalAgreement {
  id: string;
  amount: number;
  due_date: string;
  credit_folio: string;
  credit_product: string | null;
  agreement_text: string;
  acceptance: PortalAgreementAcceptance | null;
}

export type PublicPortalPayload =
  | { ok: false; reason: PortalFailureReason }
  | {
      ok: true;
      expires_at: string;
      business_name: string;
      debtor_name: string;
      currency: "USD";
      total_balance: number;
      overdue_balance: number;
      next_due_date: string | null;
      credits: PortalCredit[];
      payments: PortalPayment[];
      agreements: PortalAgreement[];
      pending_receipts: number;
      payment_link_token: string | null;
      instructions: PortalInstructions;
    };

export interface PortalTokenSummary {
  id: string;
  created_at: string;
  expires_at: string;
  revoked_at: string | null;
  last_used_at: string | null;
  use_count: number;
}

/** Mensaje que ve el deudor cuando el enlace ya no sirve. */
export function portalFailureMessage(reason: PortalFailureReason): string {
  switch (reason) {
    case "revoked":
      return "Tu asesor revocó este enlace. Pídele uno nuevo para volver a ver tu estado de cuenta.";
    case "expired":
      return "Este enlace venció. Pídele a tu asesor uno nuevo; tus datos siguen seguros.";
    case "server_error":
      return "No pudimos abrir el portal en este momento. Intenta de nuevo en unos minutos.";
    case "not_found":
    default:
      return "El enlace no es válido. Revisa que esté completo o pídele uno nuevo a tu asesor.";
  }
}

/** Estado visible de un enlace, sin revelar el token. */
export function portalLinkState(
  token: Pick<PortalTokenSummary, "expires_at" | "revoked_at">,
  now: Date = new Date()
): PortalLinkState {
  if (token.revoked_at) return "revoked";
  const expires = Date.parse(token.expires_at);
  if (Number.isNaN(expires) || expires <= now.getTime()) return "expired";
  return "active";
}

/** Días completos que le quedan al enlace (0 si ya venció). */
export function portalDaysLeft(expiresAt: string, now: Date = new Date()): number {
  const expires = Date.parse(expiresAt);
  if (Number.isNaN(expires)) return 0;
  const diff = expires - now.getTime();
  return diff <= 0 ? 0 : Math.ceil(diff / 86_400_000);
}

/**
 * Un token válido son 43 caracteres base64url. Se valida antes de
 * golpear la base para no gastar una consulta en basura evidente.
 */
export function isValidPortalToken(token: string | null | undefined): boolean {
  if (!token) return false;
  return /^[A-Za-z0-9_-]{43}$/.test(token);
}

export function portalPath(token: string): string {
  return `/portal/${token}`;
}

export function buildPortalUrl(origin: string, token: string): string {
  return `${origin.replace(/\/+$/, "")}${portalPath(token)}`;
}

/** Límites del nombre con el que el deudor firma. */
export const SIGNER_NAME_MIN_LENGTH = 3;
export const SIGNER_NAME_MAX_LENGTH = 120;

/** Normaliza espacios y unicode sin recortar letras acentuadas. */
export function normalizeSignerName(value: string): string {
  return value.normalize("NFC").replace(/\s+/g, " ").trim();
}

/**
 * Mensaje para el deudor si el nombre no sirve. Devuelve `null` cuando
 * es válido. La RPC repite la validación: el navegador no es la ley.
 */
export function signerNameError(value: string): string | null {
  const name = normalizeSignerName(value);
  if (name.length < SIGNER_NAME_MIN_LENGTH) {
    return "Escribe tu nombre completo.";
  }
  if (name.length > SIGNER_NAME_MAX_LENGTH) {
    return "El nombre es demasiado largo.";
  }
  if (/[\u0000-\u001F\u007F]/.test(name)) {
    return "El nombre contiene caracteres no válidos.";
  }
  if (!/\p{L}/u.test(name)) {
    return "El nombre debe incluir letras.";
  }
  return null;
}
