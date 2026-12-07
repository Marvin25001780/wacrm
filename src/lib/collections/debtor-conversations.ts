// ============================================================
// Conversaciones de la cartera — métricas de contacto de cobranza.
//
// La analítica general cuenta TODA la bandeja. Cobranza necesita lo
// mismo pero acotado a los deudores de la cartera, y los deudores
// importados no traen `contact_id`: se vinculan por teléfono. Estas
// funciones puras arman ese índice y filtran las conversaciones.
//
// Regla de comparación: últimos 10 dígitos.
//   "+58 414-123 45 67" → 4141234567
//   "04141234567"       → 4141234567
//   "4141234567"        → 4141234567
// Es la longitud nacional venezolana; evita falsos negativos por el
// 0 de marcación y por el código de país.
// ============================================================

import type { MetricsConversationRow } from "@/lib/metrics/conversations";

/** Últimos 10 dígitos del teléfono; null si no alcanza para comparar. */
export function phoneKey(phone: string | null | undefined): string | null {
  const digits = (phone ?? "").replace(/\D/g, "");
  if (digits.length < 7) return null;
  return digits.length > 10 ? digits.slice(-10) : digits;
}

export interface DebtorPhoneRow {
  contact_id?: string | null;
  phone_primary?: string | null;
  phone_secondary?: string | null;
}

export interface DebtorContactIndex {
  /** Contactos ya vinculados desde la ficha del deudor. */
  contactIds: Set<string>;
  /** Teléfonos normalizados de los deudores. */
  phones: Set<string>;
  /** Filas de cartera leídas (para el estado vacío). */
  debtors: number;
  /** Deudores con al menos un teléfono comparable. */
  withPhone: number;
}

export function buildDebtorContactIndex(
  rows: DebtorPhoneRow[],
): DebtorContactIndex {
  const contactIds = new Set<string>();
  const phones = new Set<string>();
  let withPhone = 0;

  for (const row of rows) {
    if (row.contact_id) contactIds.add(row.contact_id);
    const primary = phoneKey(row.phone_primary);
    const secondary = phoneKey(row.phone_secondary);
    if (primary) phones.add(primary);
    if (secondary) phones.add(secondary);
    if (primary || secondary) withPhone += 1;
  }

  return { contactIds, phones, debtors: rows.length, withPhone };
}

export interface DebtorConversationRow extends MetricsConversationRow {
  contact?: { phone: string | null } | null;
}

export function isDebtorConversation(
  row: DebtorConversationRow,
  index: DebtorContactIndex,
): boolean {
  if (row.contact_id && index.contactIds.has(row.contact_id)) return true;
  const key = phoneKey(row.contact?.phone ?? null);
  return key !== null && index.phones.has(key);
}

export function filterDebtorConversations<T extends DebtorConversationRow>(
  rows: T[],
  index: DebtorContactIndex,
): T[] {
  return rows.filter((row) => isDebtorConversation(row, index));
}
