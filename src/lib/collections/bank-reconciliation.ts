// ============================================================
// Conciliación bancaria — piezas puras (bloque 139).
//
// El banco entrega un CSV/Excel con movimientos. Aquí se detectan las
// columnas, se normalizan fecha/monto/referencia y se decide si cada
// movimiento coincide con UN comprobante pendiente del deudor.
//
// Regla de oro: solo se propone "matched" cuando hay una única
// coincidencia por referencia normalizada + monto exacto + fecha
// cercana. Varias coincidencias quedan "ambiguous" y un pago ya
// aprobado queda "duplicate". Nada se aprueba desde este archivo.
// ============================================================

export const BANK_MOVEMENT_STATUSES = [
  "pending",
  "matched",
  "ambiguous",
  "duplicate",
  "approved",
  "ignored",
  "error",
] as const;

export type BankMovementStatus = (typeof BANK_MOVEMENT_STATUSES)[number];

/** Días de tolerancia entre la fecha reportada y la del banco. */
export const MATCH_WINDOW_DAYS = 7;

export interface BankMovementDraft {
  movementDate: string;
  reference: string | null;
  amount: number;
  currency: string;
  description: string | null;
  raw: Record<string, unknown>;
}

export interface BankReceiptCandidate {
  id: string;
  debtor_id: string;
  amount: number;
  reference: string | null;
  paid_at: string;
  status: "pending" | "approved" | "rejected";
}

export interface BankMatch {
  status: BankMovementStatus;
  receiptId: string | null;
  matchedReceiptIds: string[];
  note: string | null;
}

export interface BankColumns {
  date: string;
  amount: string;
  reference: string | null;
  currency: string | null;
  description: string | null;
}

export interface ParsedBankSheet {
  movements: BankMovementDraft[];
  columns: BankColumns;
  skipped: number;
}

/** Minúsculas, sin acentos y con un solo espacio entre palabras. */
export function normalizeHeader(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Referencia comparable: mayúsculas y solo letras/números. Los bancos
 * suelen imprimir "REF. 001-234" y el deudor reporta "001234".
 */
export function normalizeBankReference(value: unknown): string {
  return String(value ?? "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

/**
 * Monto tolerante a formato venezolano e internacional:
 *   1.234,56 → 1234.56    1,234.56 → 1234.56
 *   1.234    → 1234        12,50    → 12.5
 */
export function parseBankAmount(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? Math.round(value * 100) / 100 : null;
  }

  let text = String(value ?? "").trim();
  if (!text) return null;

  const negative = /^-/.test(text) || /^\(.*\)$/.test(text);
  text = text.replace(/[^\d.,-]/g, "");
  if (!text || text === "-") return null;

  const lastComma = text.lastIndexOf(",");
  const lastDot = text.lastIndexOf(".");
  let normalized: string;

  if (lastComma >= 0 && lastDot >= 0) {
    normalized =
      lastComma > lastDot
        ? text.replace(/\./g, "").replace(",", ".")
        : text.replace(/,/g, "");
  } else if (lastComma >= 0) {
    const decimals = text.length - lastComma - 1;
    normalized =
      decimals === 2
        ? text.replace(/\./g, "").replace(",", ".")
        : text.replace(/,/g, "");
  } else if (lastDot >= 0) {
    const decimals = text.length - lastDot - 1;
    normalized =
      decimals === 2 ? text.replace(/,/g, "") : text.replace(/\./g, "");
  } else {
    normalized = text;
  }

  const amount = Number(normalized);
  if (!Number.isFinite(amount)) return null;

  const rounded = Math.round(amount * 100) / 100;
  return negative ? -Math.abs(rounded) : rounded;
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function toIsoDate(year: number, month: number, day: number): string | null {
  if (year < 1900 || year > 2200 || month < 1 || month > 12) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return `${year}-${pad(month)}-${pad(day)}`;
}

/**
 * Fecha del banco. Acepta ISO, DD/MM/AAAA (formato venezolano) y
 * AAAA/MM/DD. Si ambos números son ≤ 12 se asume día/mes.
 */
export function parseBankDate(value: unknown): string | null {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return toIsoDate(
      value.getUTCFullYear(),
      value.getUTCMonth() + 1,
      value.getUTCDate()
    );
  }

  const text = String(value ?? "").trim();
  if (!text) return null;

  const iso = text.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (iso) {
    return toIsoDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  }

  const dmy = text.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
  if (!dmy) return null;

  const first = Number(dmy[1]);
  const second = Number(dmy[2]);
  const year = dmy[3].length === 2 ? 2000 + Number(dmy[3]) : Number(dmy[3]);

  // Día/mes por defecto; si el primer número no puede ser mes, se
  // interpreta como día y viceversa.
  const day = first > 12 ? first : second > 12 ? second : first;
  const month = first > 12 ? second : second > 12 ? first : second;

  return toIsoDate(year, month, day);
}

export function parseBankCurrency(value: unknown, fallback = "USD"): string {
  const text = String(value ?? "").toLowerCase();
  if (!text.trim()) return fallback;
  if (/ves|bol[ií]var|bolivares|\bbs\b/.test(text)) return "VES";
  if (/usd|d[oó]lar|dolares|us\$|\$/.test(text)) return "USD";
  return text.trim().toUpperCase().slice(0, 8) || fallback;
}

const DATE_ALIASES = [
  "fecha",
  "fecha movimiento",
  "fecha de movimiento",
  "fecha valor",
  "f valor",
  "fecha operacion",
  "fecha de la operacion",
  "date",
  "movement date",
];

// Se priorizan las columnas de crédito/abono: un estado de cuenta con
// "Débito" y "Crédito" debe tomar solo lo que entra.
const AMOUNT_ALIASES = [
  "credito",
  "abono",
  "deposito",
  "monto abonado",
  "monto recibido",
  "importe",
  "monto",
  "amount",
  "credit",
  "monto usd",
];

const REFERENCE_ALIASES = [
  "referencia",
  "referencia bancaria",
  "referencia de pago",
  "nro referencia",
  "numero referencia",
  "numero de referencia",
  "n referencia",
  "ref",
  "reference",
];

const CURRENCY_ALIASES = ["moneda", "currency", "divisa"];

const DESCRIPTION_ALIASES = [
  "descripcion",
  "concepto",
  "detalle",
  "detalle del movimiento",
  "description",
  "memo",
];

function findColumn(headers: string[], aliases: string[]): string | null {
  const exact = new Map(headers.map((header) => [normalizeHeader(header), header]));
  for (const alias of aliases) {
    const hit = exact.get(normalizeHeader(alias));
    if (hit) return hit;
  }

  for (const header of headers) {
    const normalized = normalizeHeader(header);
    if (aliases.some((alias) => normalized.includes(normalizeHeader(alias)))) {
      return header;
    }
  }

  return null;
}

export function detectBankColumns(headers: string[]): BankColumns | null {
  const date = findColumn(headers, DATE_ALIASES);
  const amount = findColumn(headers, AMOUNT_ALIASES);
  if (!date || !amount) return null;

  return {
    date,
    amount,
    reference: findColumn(headers, REFERENCE_ALIASES),
    currency: findColumn(headers, CURRENCY_ALIASES),
    description: findColumn(headers, DESCRIPTION_ALIASES),
  };
}

function cellText(value: unknown): string {
  return String(value ?? "").trim();
}

/**
 * Convierte las filas del archivo en movimientos. Se descartan las
 * filas sin fecha/monto válido y los débitos (monto ≤ 0); el resto se
 * conserva con su moneda para que la API convierta los bolívares y
 * descarte las divisas que no sabe cruzar.
 */
export function parseBankSheet(
  rows: Record<string, unknown>[]
): ParsedBankSheet {
  if (rows.length === 0) {
    throw new Error("El archivo no contiene filas de datos.");
  }

  const headers = Object.keys(rows[0] ?? {});
  const columns = detectBankColumns(headers);
  if (!columns) {
    throw new Error(
      `No se encontraron columnas de fecha y monto. Encabezados leídos: ${
        headers.join(", ") || "(ninguno)"
      }.`
    );
  }

  const movements: BankMovementDraft[] = [];
  let skipped = 0;

  for (const row of rows) {
    const movementDate = parseBankDate(row[columns.date]);
    const amount = parseBankAmount(row[columns.amount]);

    if (!movementDate || amount == null || amount <= 0) {
      skipped += 1;
      continue;
    }

    const reference = columns.reference
      ? cellText(row[columns.reference]) || null
      : null;

    movements.push({
      movementDate,
      reference,
      amount,
      currency: columns.currency
        ? parseBankCurrency(row[columns.currency])
        : "USD",
      description: columns.description
        ? cellText(row[columns.description]) || null
        : null,
      raw: row,
    });
  }

  return { movements, columns, skipped };
}

function daysBetween(a: string, b: string): number {
  const first = Date.parse(`${a.slice(0, 10)}T00:00:00Z`);
  const second = Date.parse(`${b.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(first) || Number.isNaN(second)) return Number.POSITIVE_INFINITY;
  return Math.abs(first - second) / 86_400_000;
}

function sameAmount(a: number, b: number): boolean {
  // Comparar en centavos evita el ruido de punto flotante y permite
  // un centavo de diferencia por redondeo del banco.
  return Math.abs(Math.round(Number(a) * 100) - Math.round(Number(b) * 100)) <= 1;
}

/**
 * Decide el estado de un movimiento contra los comprobantes del
 * negocio. No escribe nada: el llamador persiste el resultado.
 */
export function matchBankMovement(
  movement: BankMovementDraft,
  receipts: BankReceiptCandidate[]
): BankMatch {
  const reference = normalizeBankReference(movement.reference);
  if (!reference) {
    return {
      status: "pending",
      receiptId: null,
      matchedReceiptIds: [],
      note: "Sin referencia: no se puede conciliar automáticamente.",
    };
  }

  const candidates = receipts.filter(
    (receipt) =>
      receipt.status !== "rejected" &&
      normalizeBankReference(receipt.reference) === reference &&
      sameAmount(receipt.amount, movement.amount) &&
      daysBetween(receipt.paid_at, movement.movementDate) <= MATCH_WINDOW_DAYS
  );

  const pending = candidates.filter((receipt) => receipt.status === "pending");
  if (pending.length === 1) {
    return {
      status: "matched",
      receiptId: pending[0].id,
      matchedReceiptIds: [pending[0].id],
      note: null,
    };
  }
  if (pending.length > 1) {
    return {
      status: "ambiguous",
      receiptId: null,
      matchedReceiptIds: pending.map((receipt) => receipt.id),
      note: `${pending.length} comprobantes pendientes coinciden con la referencia y el monto.`,
    };
  }

  const approved = candidates.filter((receipt) => receipt.status === "approved");
  if (approved.length > 0) {
    return {
      status: "duplicate",
      receiptId: approved[0].id,
      matchedReceiptIds: approved.map((receipt) => receipt.id),
      note: "Ese pago ya fue aprobado antes.",
    };
  }

  return {
    status: "pending",
    receiptId: null,
    matchedReceiptIds: [],
    note: "No hay un comprobante pendiente con esa referencia y monto.",
  };
}

/**
 * Base estable para la huella del movimiento. Se calcula en el
 * servidor con SHA-256 y evita duplicar al reimportar el mismo archivo.
 * Si no hay referencia se usa la descripción para distinguir filas.
 * La moneda solo se añade cuando no es USD para no invalidar las
 * huellas ya guardadas por importaciones anteriores.
 */
export function bankFingerprintBase(input: {
  bank: string;
  movementDate: string;
  reference: string | null;
  amount: number;
  description?: string | null;
  currency?: string | null;
}): string {
  const reference = normalizeBankReference(input.reference);
  const currency = String(input.currency ?? "USD").toUpperCase();
  const parts = [
    normalizeHeader(input.bank),
    input.movementDate,
    reference,
    input.amount.toFixed(2),
    reference ? "" : normalizeHeader(input.description ?? ""),
  ];
  // Solo se añade la moneda cuando no es USD: así las huellas de las
  // importaciones anteriores en dólares siguen siendo válidas.
  if (currency !== "USD") parts.push(currency);
  return parts.join("|");
}
