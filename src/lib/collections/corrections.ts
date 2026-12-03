// ============================================================
// Corrección de dinero (bloque 142).
//
// Reglas compartidas por la ficha del deudor y la bandeja de
// comprobantes. La base vuelve a validarlas: aquí solo se evita que
// el usuario llegue a un error evitable.
// ============================================================

export const VOID_REASON_MIN = 5;
export const VOID_REASON_MAX = 300;

/** Recorta el motivo y lo deja en una sola línea. `null` si es muy corto. */
export function normalizeVoidReason(value: string): string | null {
  const normalized = value.trim().replace(/\s+/g, " ");
  if (normalized.length < VOID_REASON_MIN) return null;
  return normalized.slice(0, VOID_REASON_MAX);
}

const RECEIPT_NOTE =
  /^Comprobante ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/**
 * Comprobante que originó un pago.
 *
 * `receipt_id` llega con la 142. Para bases sin migrar (o pagos
 * viejos) se reconoce el formato que usaba el 135 en `notes`; así la
 * ficha no ofrece anular un pago que descuadraría el comprobante.
 */
export function paymentReceiptId(payment: {
  receipt_id?: string | null;
  source?: string | null;
  notes?: string | null;
}): string | null {
  if (payment.receipt_id) return payment.receipt_id;
  if (payment.source !== "link" || !payment.notes) return null;
  return RECEIPT_NOTE.exec(payment.notes.trim())?.[1] ?? null;
}
