// ============================================================
// Cobros en bolívares — piezas puras (bloque 141).
//
// La cartera y los pagos se guardan en USD. Cuando el deudor paga en
// VES, el comprobante conserva el monto original y la tasa aplicada;
// el equivalente en USD lo calcula el servidor (RPC) con la tasa de
// `exchange_rates`. Aquí viven la selección de tasa y las etiquetas
// que usan la UI y la conciliación.
//
// Regla: sin tasa no hay conversión. Nunca se usa una tasa inventada
// ni la del navegador.
// ============================================================

import { formatUsd } from "./format";
import { bsToUsd, formatBs, round2 } from "@/lib/pos/money";

export interface ExchangeRateRow {
  rate_date: string;
  rate: number | string;
  source?: string | null;
}

/**
 * Última tasa con `rate_date` <= la fecha pedida. Si no hay ninguna
 * anterior, devuelve la más reciente registrada (los bancos no
 * publican sábados ni domingos y el lunes suele usar la del viernes).
 */
export function pickExchangeRate(
  rates: ExchangeRateRow[],
  date: string
): ExchangeRateRow | null {
  const valid = rates
    .map((row) => ({ ...row, rate: Number(row.rate) }))
    .filter((row) => Number.isFinite(row.rate) && row.rate > 0)
    .sort((a, b) => (a.rate_date < b.rate_date ? 1 : a.rate_date > b.rate_date ? -1 : 0));

  if (valid.length === 0) return null;

  const target = date.slice(0, 10);
  const onOrBefore = valid.find((row) => row.rate_date.slice(0, 10) <= target);
  return onOrBefore ?? valid[0];
}

export function rateSourceLabel(source: string | null | undefined): string {
  if (source === "bcv") return "BCV";
  if (source === "manual") return "Manual";
  return "Sin fuente";
}

/** `45,20` con hasta 4 decimales, sin ceros de relleno. */
export function formatRate(rate: number | string | null | undefined): string {
  const value = Number(rate);
  if (!Number.isFinite(value) || value <= 0) return "—";
  return new Intl.NumberFormat("es-VE", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  }).format(value);
}

export interface MoneyWithRate {
  amount: number | string;
  currency?: string | null;
  amount_original?: number | string | null;
  exchange_rate?: number | string | null;
}

/** Etiqueta principal: lo que el deudor pagó, en su moneda. */
export function moneyPrimaryLabel(money: MoneyWithRate): string {
  const amount = Number(money.amount) || 0;
  const original = Number(money.amount_original) || 0;

  if (money.currency === "VES" && original > 0) {
    return formatBs(original);
  }
  return formatUsd(amount);
}

/** Etiqueta secundaria: el equivalente en USD y la tasa usada. */
export function moneySecondaryLabel(money: MoneyWithRate): string | null {
  if (money.currency !== "VES") return null;

  const rate = Number(money.exchange_rate);
  if (!Number.isFinite(rate) || rate <= 0) {
    return "Sin tasa aplicada";
  }

  const usd = Number(money.amount) > 0
    ? Number(money.amount)
    : bsToUsd(Number(money.amount_original) || 0, rate);

  return `${formatUsd(round2(usd))} · tasa ${formatRate(rate)}`;
}

/** `Bs 1.234,56` sin el prefijo de formato USD de la cartera. */
export function formatBsAmount(value: number | string | null | undefined): string {
  return formatBs(Number(value) || 0);
}

/**
 * Convierte un monto en VES a USD para conciliar movimientos del
 * banco. Devuelve null si no hay tasa utilizable.
 */
export function vesToUsd(amount: number, rate: number | null | undefined): number | null {
  const value = Number(amount);
  const rateValue = Number(rate);
  if (!Number.isFinite(value) || value <= 0) return null;
  if (!Number.isFinite(rateValue) || rateValue <= 0) return null;
  return round2(value / rateValue);
}
