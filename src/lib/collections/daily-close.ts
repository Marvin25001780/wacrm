// ============================================================
// Cierre diario de cobranza (bloque 143).
//
// Agrega lo que ya existe —pagos, comprobantes aprobados y
// movimientos del banco— en un corte por día operativo de Venezuela.
// No crea un libro nuevo ni mueve saldos: es una lectura.
//
// El día se corta a las 00:00 de America/Caracas (UTC-4 todo el año),
// no con el reloj del navegador.
// ============================================================

import {
  COLLECTION_PAYMENT_METHODS,
  labelFor,
} from "@/types/collections";
import { formatUsd } from "./format";

export interface DailyClosePayment {
  id: string;
  debtor_id: string;
  debtor_name?: string | null;
  installment_id?: string | null;
  amount: number | string;
  paid_at: string;
  method?: string | null;
  reference?: string | null;
  source?: string | null;
  created_by?: string | null;
  agent_name?: string | null;
}

export interface DailyCloseReceipt {
  id: string;
  debtor_id: string;
  debtor_name?: string | null;
  amount: number | string;
  amount_original?: number | string | null;
  currency?: string | null;
  exchange_rate?: number | string | null;
  reference?: string | null;
  reviewed_at?: string | null;
}

export interface DailyCloseMovement {
  status: string;
  amount?: number | string | null;
}

export interface DailyCloseBreakdown {
  key: string;
  label: string;
  count: number;
  amount: number;
}

export interface DailyCloseTotals {
  totalUsd: number;
  payments: number;
  bsCollected: number;
  bsUsdEquivalent: number;
  receiptsVes: number;
  receiptsUsd: number;
  pendingReceipts: number;
  pendingMovements: number;
  movements: number;
  byMethod: DailyCloseBreakdown[];
  bySource: DailyCloseBreakdown[];
  byAgent: DailyCloseBreakdown[];
}

export interface DailyClosePayload {
  date: string;
  payments: DailyClosePayment[];
  receipts: DailyCloseReceipt[];
  totals: DailyCloseTotals;
  availability: {
    receipts: boolean;
    movements: boolean;
  };
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** `true` solo para un día ISO real (rechaza 2026-02-31). */
export function isValidIsoDate(value: string): boolean {
  if (!DATE_PATTERN.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}

/**
 * Rango [inicio, fin) del día operativo en hora de Venezuela.
 * Se devuelve en ISO UTC para filtrar columnas `timestamptz`.
 */
export function operatingDayRange(date: string): {
  startIso: string;
  endIso: string;
} {
  const [year, month, day] = date.split("-").map(Number);
  const next = new Date(Date.UTC(year, month - 1, day + 1));
  const nextDate = next.toISOString().slice(0, 10);
  return {
    startIso: new Date(`${date}T00:00:00-04:00`).toISOString(),
    endIso: new Date(`${nextDate}T00:00:00-04:00`).toISOString(),
  };
}

export const PENDING_MOVEMENT_STATUSES = new Set([
  "pending",
  "ambiguous",
  "error",
]);

export const MOVEMENT_STATUS_LABELS: Record<string, string> = {
  pending: "Pendiente",
  matched: "Cruzado",
  ambiguous: "Ambiguo",
  duplicate: "Duplicado",
  approved: "Aprobado",
  ignored: "Ignorado",
  error: "Error",
};

export function movementStatusLabel(status: string): string {
  return MOVEMENT_STATUS_LABELS[status] ?? status;
}

interface SummarizeInput {
  payments: DailyClosePayment[];
  receipts: DailyCloseReceipt[];
  movements: DailyCloseMovement[];
  pendingReceipts: number;
}

export const PAYMENT_SOURCE_LABELS: Record<string, string> = {
  manual: "Manual",
  import: "Importación",
  link: "Comprobante",
  adjustment: "Ajuste",
};

function accumulate(
  map: Map<string, { label: string; count: number; amount: number }>,
  key: string,
  label: string,
  amount: number,
) {
  const current = map.get(key) ?? { label, count: 0, amount: 0 };
  current.count += 1;
  current.amount += amount;
  map.set(key, current);
}

function toRows(
  map: Map<string, { label: string; count: number; amount: number }>,
): DailyCloseBreakdown[] {
  return [...map.entries()]
    .map(([key, value]) => ({
      key,
      label: value.label,
      count: value.count,
      // Se redondea aquí para que la UI y el CSV muestren lo mismo.
      amount: Math.round(value.amount * 100) / 100,
    }))
    .sort((a, b) => b.amount - a.amount);
}

/** Suma pagos y comprobantes del día sin tocar la base. */
export function summarizeDailyClose(input: SummarizeInput): DailyCloseTotals {
  const methodMap = new Map<string, { label: string; count: number; amount: number }>();
  const sourceMap = new Map<string, { label: string; count: number; amount: number }>();
  const agentMap = new Map<string, { label: string; count: number; amount: number }>();

  let totalUsd = 0;
  for (const payment of input.payments) {
    const amount = Number(payment.amount) || 0;
    totalUsd += amount;
    const method = payment.method ?? "sin_metodo";
    accumulate(
      methodMap,
      method,
      method === "sin_metodo"
        ? "Sin método"
        : labelFor(COLLECTION_PAYMENT_METHODS, method),
      amount,
    );
    const source = payment.source ?? "manual";
    accumulate(
      sourceMap,
      source,
      PAYMENT_SOURCE_LABELS[source] ?? source,
      amount,
    );
    accumulate(
      agentMap,
      payment.created_by ?? "sin_gestor",
      payment.agent_name ?? "Sin gestor",
      amount,
    );
  }

  let bsCollected = 0;
  let bsUsdEquivalent = 0;
  let receiptsVes = 0;
  let receiptsUsd = 0;
  for (const receipt of input.receipts) {
    if (receipt.currency === "VES") {
      bsCollected += Number(receipt.amount_original) || 0;
      bsUsdEquivalent += Number(receipt.amount) || 0;
      receiptsVes += 1;
    } else {
      receiptsUsd += 1;
    }
  }

  const pendingMovements = input.movements.filter((movement) =>
    PENDING_MOVEMENT_STATUSES.has(movement.status),
  ).length;

  return {
    totalUsd: Math.round(totalUsd * 100) / 100,
    payments: input.payments.length,
    bsCollected: Math.round(bsCollected * 100) / 100,
    bsUsdEquivalent: Math.round(bsUsdEquivalent * 100) / 100,
    receiptsVes,
    receiptsUsd,
    pendingReceipts: input.pendingReceipts,
    pendingMovements,
    movements: input.movements.length,
    byMethod: toRows(methodMap),
    bySource: toRows(sourceMap),
    byAgent: toRows(agentMap),
  };
}

/** Etiqueta corta para el CSV y las tarjetas. */
export function bsEquivalentLabel(total: DailyCloseTotals): string {
  return total.receiptsVes > 0
    ? `${formatUsd(total.bsUsdEquivalent)} en ${total.receiptsVes} comprobante(s)`
    : "Sin comprobantes en bolívares";
}
