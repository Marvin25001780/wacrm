// ============================================================
// Importación de productos desde CSV / Excel.
//
// Dos plantillas:
//   1. POS general (nombre, sku, precio, ...): inserta en el POS.
//   2. Drostig (repuestos de moto): SKU | Nombre_Pieza | Sinonimos |
//      Marca_Moto | Modelo_Año | Ubicacion_Estante | Costo_Base_USD |
//      Stock_Actual | Stock_Minimo | Es_Parte_Electrica. Se envía a
//      `mkt_import_drostig`, que crea/actualiza el producto POS sin
//      pisar su costo real y publica el listing en el marketplace.
//
// La cabecera es flexible: acepta los nombres del sistema y sus
// alias en español o inglés. Los números aceptan coma o punto
// decimal. El parseo no toca la base: solo valida y clasifica.
// ============================================================

import { normalizeHeader, parseBool, parseCsv } from "@/lib/pos/csv";
import { toNumber } from "@/lib/pos/money";

export type ImportKind = "product" | "supply" | "service";

export interface ParsedProductRow {
  /** Número de fila del CSV, contando la cabecera como 1. */
  line: number;
  name: string;
  sku: string | null;
  barcode: string | null;
  categoryName: string | null;
  categoryId: string | null;
  unit: string;
  kind: ImportKind;
  cost: number;
  price: number;
  stock: number;
  minStock: number;
  taxable: boolean;
  trackInventory: boolean;
  description: string | null;
  /** Motivo por el que la fila no se puede importar. */
  error: string | null;
}

export interface ParseProductsResult {
  rows: ParsedProductRow[];
  headers: string[];
  missingColumns: string[];
  delimiter: string;
}

export interface ExistingProduct {
  sku: string | null;
  barcode: string | null;
}

const ALIASES: Record<string, string[]> = {
  name: ["nombre", "name", "producto", "articulo", "item"],
  sku: ["sku", "codigo", "codigo_interno", "clave"],
  barcode: ["codigo_barras", "barcode", "ean", "barra", "codigo_de_barra"],
  category: ["categoria", "category", "rubro", "departamento", "linea"],
  unit: ["unidad", "unit", "medida", "unidad_de_medida"],
  kind: ["tipo", "kind", "clase"],
  cost: ["costo", "cost", "costo_usd", "precio_compra", "costo_compra"],
  price: ["precio", "price", "precio_usd", "precio_venta", "pvp", "venta"],
  stock: ["stock", "existencia", "existencias", "cantidad", "inventario"],
  minStock: ["stock_minimo", "min_stock", "minimo", "min", "stock_min"],
  taxable: ["gravable", "taxable", "iva", "lleva_iva"],
  trackInventory: [
    "controla_inventario",
    "track_inventory",
    "control_inventario",
    "inventariable",
  ],
  description: ["descripcion", "description", "detalle", "notas"],
};

/** Cabecera que descarga la plantilla y que el importador entiende. */
export const IMPORT_HEADERS = [
  "nombre",
  "sku",
  "codigo_barras",
  "categoria",
  "unidad",
  "tipo",
  "costo",
  "precio",
  "stock",
  "stock_minimo",
  "gravable",
  "controla_inventario",
  "descripcion",
];

function findColumn(headers: string[], field: string): number {
  const aliases = ALIASES[field] ?? [field];
  return headers.findIndex((header) => aliases.includes(header));
}

function kindOf(value: string): ImportKind {
  const text = normalizeHeader(value);
  if (text.includes("insumo") || text.includes("supply")) return "supply";
  if (text.includes("servicio") || text.includes("service")) return "service";
  return "product";
}

function clean(value: string | undefined): string | null {
  const text = (value ?? "").trim();
  return text === "" ? null : text;
}

export function parseProductsCsv(
  text: string,
  categories: { id: string; name: string }[],
  existing: ExistingProduct[],
): ParseProductsResult {
  return parseProductsTable(parseCsv(text), categories, existing, text);
}

/** Igual que `parseProductsCsv` pero recibe la tabla ya leída (CSV o Excel). */
export function parseProductsTable(
  table: string[][],
  categories: { id: string; name: string }[],
  existing: ExistingProduct[],
  sourceText?: string,
): ParseProductsResult {
  const headers = (table[0] ?? []).map(normalizeHeader);
  const body = table.slice(1);

  const columns = {
    name: findColumn(headers, "name"),
    sku: findColumn(headers, "sku"),
    barcode: findColumn(headers, "barcode"),
    category: findColumn(headers, "category"),
    unit: findColumn(headers, "unit"),
    kind: findColumn(headers, "kind"),
    cost: findColumn(headers, "cost"),
    price: findColumn(headers, "price"),
    stock: findColumn(headers, "stock"),
    minStock: findColumn(headers, "minStock"),
    taxable: findColumn(headers, "taxable"),
    trackInventory: findColumn(headers, "trackInventory"),
    description: findColumn(headers, "description"),
  };

  const missingColumns: string[] = [];
  if (columns.name < 0) missingColumns.push("nombre");

  const categoryMap = new Map(
    categories.map((category) => [normalizeHeader(category.name), category]),
  );
  const existingSkus = new Set(
    existing
      .map((product) => product.sku?.trim().toLowerCase())
      .filter((value): value is string => Boolean(value)),
  );
  const existingBarcodes = new Set(
    existing
      .map((product) => product.barcode?.trim().toLowerCase())
      .filter((value): value is string => Boolean(value)),
  );

  const fileSkus = new Set<string>();
  const fileBarcodes = new Set<string>();

  const rows = body.map((cells, index): ParsedProductRow => {
    const line = index + 2;
    const get = (column: number) => (column >= 0 ? (cells[column] ?? "") : "");

    const name = get(columns.name).trim();
    const sku = clean(get(columns.sku));
    const barcode = clean(get(columns.barcode));
    const categoryName = clean(get(columns.category));
    const kind = kindOf(get(columns.kind));
    const cost = toNumber(get(columns.cost));
    const price = toNumber(get(columns.price));
    const stock = toNumber(get(columns.stock));
    const minStock = toNumber(get(columns.minStock));
    const taxable = parseBool(get(columns.taxable), true);
    const trackInventory = parseBool(
      get(columns.trackInventory),
      kind !== "service",
    );
    const unit = clean(get(columns.unit)) ?? "unidad";
    const description = clean(get(columns.description));

    const category = categoryName
      ? categoryMap.get(normalizeHeader(categoryName))
      : undefined;

    let error: string | null = null;

    if (name.length < 2) {
      error = "Falta el nombre";
    } else if (kind !== "supply" && price <= 0) {
      error = "Falta el precio de venta";
    } else if (cost < 0) {
      error = "El costo no puede ser negativo";
    } else if (stock < 0) {
      error = "El stock no puede ser negativo";
    } else if (minStock < 0) {
      error = "El stock mínimo no puede ser negativo";
    } else if (sku && (existingSkus.has(sku.toLowerCase()) || fileSkus.has(sku.toLowerCase()))) {
      error = "El SKU ya existe";
    } else if (
      barcode &&
      (existingBarcodes.has(barcode.toLowerCase()) ||
        fileBarcodes.has(barcode.toLowerCase()))
    ) {
      error = "El código de barras ya existe";
    }

    if (!error) {
      if (sku) fileSkus.add(sku.toLowerCase());
      if (barcode) fileBarcodes.add(barcode.toLowerCase());
    }

    return {
      line,
      name,
      sku,
      barcode,
      categoryName,
      categoryId: category?.id ?? null,
      unit,
      kind,
      cost,
      price: kind === "supply" ? 0 : price,
      stock: kind === "service" ? 0 : stock,
      minStock,
      taxable,
      trackInventory: kind === "service" ? false : trackInventory,
      description,
      error,
    };
  });

  return {
    rows,
    headers,
    missingColumns,
    delimiter: sourceText ? detectDelimiterSafe(sourceText) : ",",
  };
}

function detectDelimiterSafe(text: string): string {
  // El parser ya lo detectó; se expone solo para mostrarlo en la vista.
  const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
  return firstLine.includes(";") ? ";" : ",";
}

// ============================================================
// Plantilla Drostig (repuestos de moto)
// ============================================================

export interface ParsedDrostigRow {
  /** Número de fila del archivo, contando la cabecera como 1. */
  line: number;
  sku: string | null;
  name: string;
  synonyms: string | null;
  brand: string | null;
  model: string | null;
  yearFrom: number | null;
  yearTo: number | null;
  shelfLocation: string | null;
  basePriceUsd: number;
  stock: number;
  minStock: number;
  isElectrical: boolean;
  error: string | null;
}

export interface ParseDrostigResult {
  rows: ParsedDrostigRow[];
  headers: string[];
  missingColumns: string[];
  delimiter: string;
}

export interface DrostigImportPayloadRow {
  name: string;
  sku: string | null;
  synonyms: string | null;
  brand: string | null;
  model: string | null;
  year_from: number | null;
  year_to: number | null;
  shelf_location: string | null;
  base_price_usd: number;
  stock: number;
  min_stock: number;
  is_electrical: boolean;
}

/** Cabecera exacta de la plantilla Drostig para tiendas. */
export const DROSTIG_IMPORT_HEADERS = [
  "SKU",
  "Nombre_Pieza",
  "Sinonimos",
  "Marca_Moto",
  "Modelo_Año",
  "Ubicacion_Estante",
  "Costo_Base_USD",
  "Stock_Actual",
  "Stock_Minimo",
  "Es_Parte_Electrica",
];

const DROSTIG_ALIASES: Record<string, string[]> = {
  sku: ["sku", "codigo", "codigo_sku", "clave"],
  name: ["nombre_pieza", "nombre", "pieza", "name", "producto"],
  synonyms: ["sinonimos", "sinonimo", "synonyms", "alias"],
  brand: ["marca_moto", "marca", "brand"],
  modelYear: [
    "modelo_ano",
    "modelo_año",
    "modelo_y_ano",
    "modelo_ano_moto",
    "ano_modelo",
    "modelo",
  ],
  shelfLocation: [
    "ubicacion_estante",
    "ubicacion",
    "estante",
    "ubicacion_en_estante",
    "shelf_location",
  ],
  basePrice: [
    "costo_base_usd",
    "costo_base",
    "base_price_usd",
    "costo_usd",
    "precio_base_usd",
  ],
  stock: ["stock_actual", "stock", "existencia", "existencias", "cantidad"],
  minStock: ["stock_minimo", "min_stock", "minimo", "stock_min"],
  isElectrical: [
    "es_parte_electrica",
    "parte_electrica",
    "es_electrica",
    "electrica",
    "is_electrical",
  ],
};

function findDrostigColumn(headers: string[], field: keyof typeof DROSTIG_ALIASES): number {
  const aliases = DROSTIG_ALIASES[field];
  return headers.findIndex((header) => aliases.includes(header));
}

/** Detecta si la primera fila corresponde a la plantilla Drostig. */
export function isDrostigHeader(table: string[][]): boolean {
  const headers = (table[0] ?? []).map(normalizeHeader);
  if (headers.length === 0) return false;
  return [
    "nombre_pieza",
    "costo_base_usd",
    "marca_moto",
    "ubicacion_estante",
    "es_parte_electrica",
    "stock_actual",
  ].some((column) => headers.includes(column));
}

const YEAR_MIN = 1950;
const YEAR_MAX = 2100;

/** Separa "CB 150 2015-2020" en modelo + rango de años. */
export function parseModelYear(raw: string): {
  model: string | null;
  yearFrom: number | null;
  yearTo: number | null;
  error: string | null;
} {
  const text = raw.trim();
  if (!text) {
    return { model: null, yearFrom: null, yearTo: null, error: null };
  }

  let error: string | null = null;
  const years: number[] = [];
  let rest = text;

  // Rangos explícitos: 2015-2020, 2015 / 2020, 2015 a 2020, 2015 al 2020.
  rest = rest.replace(
    /\b(\d{4})\s*(?:-|–|—|\/|a|al|hasta)\s*(\d{4})\b/gi,
    (_match, fromRaw: string, toRaw: string) => {
      const from = Number(fromRaw);
      const to = Number(toRaw);
      for (const year of [from, to]) {
        if (year < YEAR_MIN || year > YEAR_MAX) {
          error = "Año inválido en Modelo_Año";
        }
      }
      if (from > to) {
        error = "El año hasta es menor que el año desde";
      }
      years.push(from, to);
      return " ";
    },
  );

  // Años sueltos: 2018, "2018, 2019".
  rest = rest.replace(/\b(\d{4})\b/g, (_match, yearRaw: string) => {
    const year = Number(yearRaw);
    if (year < YEAR_MIN || year > YEAR_MAX) {
      error = "Año inválido en Modelo_Año";
      return " ";
    }
    years.push(year);
    return " ";
  });

  const model =
    rest
      .replace(/[()\[\]{}]/g, " ")
      .replace(/[\s,;|/]+/g, " ")
      .replace(/^[\s\-–—]+|[\s\-–—]+$/g, "")
      .trim() || null;

  return {
    model,
    yearFrom: years.length > 0 ? Math.min(...years) : null,
    yearTo: years.length > 0 ? Math.max(...years) : null,
    error,
  };
}

function strictNumber(value: string, fallback: number): number {
  const text = value.trim();
  if (text === "") return fallback;
  const parsed = toNumber(text, Number.NaN);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

/** Parsea una tabla Drostig ya leída (CSV o Excel). */
export function parseDrostigTable(table: string[][]): ParseDrostigResult {
  const headers = (table[0] ?? []).map(normalizeHeader);
  const body = table.slice(1);

  const columns = {
    sku: findDrostigColumn(headers, "sku"),
    name: findDrostigColumn(headers, "name"),
    synonyms: findDrostigColumn(headers, "synonyms"),
    brand: findDrostigColumn(headers, "brand"),
    modelYear: findDrostigColumn(headers, "modelYear"),
    shelfLocation: findDrostigColumn(headers, "shelfLocation"),
    basePrice: findDrostigColumn(headers, "basePrice"),
    stock: findDrostigColumn(headers, "stock"),
    minStock: findDrostigColumn(headers, "minStock"),
    isElectrical: findDrostigColumn(headers, "isElectrical"),
  };

  const missingColumns: string[] = [];
  if (columns.name < 0) missingColumns.push("Nombre_Pieza");
  if (columns.basePrice < 0) missingColumns.push("Costo_Base_USD");

  const fileSkus = new Set<string>();

  const rows = body.map((cells, index): ParsedDrostigRow => {
    const line = index + 2;
    const get = (column: number) => (column >= 0 ? (cells[column] ?? "") : "");

    const sku = clean(get(columns.sku));
    const name = get(columns.name).trim();
    const synonyms = clean(get(columns.synonyms));
    const brand = clean(get(columns.brand));
    const shelfLocation = clean(get(columns.shelfLocation));
    const rawModelYear = get(columns.modelYear).trim();
    const yearInfo = parseModelYear(rawModelYear);

    const rawBase = get(columns.basePrice).trim();
    const basePriceUsd = strictNumber(rawBase, Number.NaN);
    const stock = strictNumber(get(columns.stock), 0);
    const minStock = strictNumber(get(columns.minStock), 0);
    const isElectrical = parseBool(get(columns.isElectrical), false);

    let error: string | null = null;
    if (name.length < 2) {
      error = "Falta el nombre de la pieza";
    } else if (rawBase === "") {
      error = "Falta Costo_Base_USD";
    } else if (!Number.isFinite(basePriceUsd) || basePriceUsd < 0) {
      error = "Costo_Base_USD inválido";
    } else if (!Number.isFinite(stock) || stock < 0) {
      error = "Stock_Actual inválido";
    } else if (!Number.isFinite(minStock) || minStock < 0) {
      error = "Stock_Minimo inválido";
    } else if (yearInfo.error) {
      error = yearInfo.error;
    } else if (sku && fileSkus.has(sku.toLowerCase())) {
      error = "SKU repetido en el archivo";
    }

    if (!error && sku) {
      fileSkus.add(sku.toLowerCase());
    }

    return {
      line,
      sku,
      name,
      synonyms,
      brand,
      model: yearInfo.model,
      yearFrom: yearInfo.yearFrom,
      yearTo: yearInfo.yearTo,
      shelfLocation,
      basePriceUsd: Number.isFinite(basePriceUsd) ? basePriceUsd : 0,
      stock: Number.isFinite(stock) ? stock : 0,
      minStock: Number.isFinite(minStock) ? minStock : 0,
      isElectrical,
      error,
    };
  });

  return {
    rows,
    headers,
    missingColumns,
    delimiter: ",",
  };
}

export function parseDrostigCsv(text: string): ParseDrostigResult {
  const result = parseDrostigTable(parseCsv(text));
  return {
    ...result,
    delimiter: detectDelimiterSafe(text),
  };
}

/** Filas listas para el RPC `mkt_import_drostig`. */
export function toDrostigPayload(
  rows: ParsedDrostigRow[],
): DrostigImportPayloadRow[] {
  return rows
    .filter((row) => !row.error)
    .map((row) => ({
      name: row.name,
      sku: row.sku,
      synonyms: row.synonyms,
      brand: row.brand,
      model: row.model,
      year_from: row.yearFrom,
      year_to: row.yearTo,
      shelf_location: row.shelfLocation,
      base_price_usd: row.basePriceUsd,
      stock: row.stock,
      min_stock: row.minStock,
      is_electrical: row.isElectrical,
    }));
}

/** Plantilla Drostig vacía con dos repuestos de ejemplo. */
export function templateDrostigRows(): string[][] {
  return [
    DROSTIG_IMPORT_HEADERS,
    [
      "DRO-PF-001",
      "Pastillas de freno delanteras",
      "pastillas, balatas, freno delantero",
      "Honda",
      "CB 150 2015-2020",
      "A-01",
      "12,50",
      "8",
      "2",
      "NO",
    ],
    [
      "DRO-REG-014",
      "Regulador de voltaje",
      "regulador, rectificador",
      "Yamaha",
      "YBR 125 2018-2023",
      "B-04",
      "18,00",
      "5",
      "1",
      "SI",
    ],
  ];
}

/** Plantilla vacía con dos ejemplos. */
export function templateRows(): string[][] {
  return [
    IMPORT_HEADERS,
    [
      "Café molido 250 g",
      "CAFE-250",
      "7591234567890",
      "Bebidas",
      "unidad",
      "producto",
      "2,50",
      "5,00",
      "12",
      "4",
      "si",
      "si",
      "Bolsa de 250 gramos",
    ],
    [
      "Servicio de instalación",
      "INST-01",
      "",
      "",
      "servicio",
      "servicio",
      "0",
      "15,00",
      "0",
      "0",
      "no",
      "no",
      "Se cobra por visita",
    ],
  ];
}
