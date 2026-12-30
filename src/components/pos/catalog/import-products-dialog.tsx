"use client";

import { useMemo, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Download,
  FileText,
  Loader2,
  Upload,
  X,
} from "lucide-react";

import { PosButton } from "@/components/pos/pos-shell";
import { createClient } from "@/lib/supabase/client";
import { CATEGORY_COLORS, type Category, type Product } from "@/components/pos/catalog/types";
import { downloadCsv, normalizeHeader, parseCsv } from "@/lib/pos/csv";
import {
  DROSTIG_IMPORT_HEADERS,
  IMPORT_HEADERS,
  isDrostigHeader,
  parseDrostigTable,
  parseProductsTable,
  templateDrostigRows,
  templateRows,
  toDrostigPayload,
  type ParseDrostigResult,
  type ParseProductsResult,
} from "@/lib/pos/product-import";
import { formatUsd, round2, toNumber } from "@/lib/pos/money";

interface ImportResult {
  created: number;
  updated?: number;
  listings?: number;
  skipped: number;
  stock: number;
  categories: number;
  template?: "pos" | "drostig";
  error?: string;
}

function excelCellText(value: unknown): string {
  if (value == null) return "";
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    if (Array.isArray(obj.richText)) {
      return (obj.richText as { text?: string }[])
        .map((part) => part.text ?? "")
        .join("");
    }
    if (obj.result != null) return String(obj.result);
    if (obj.text != null) return String(obj.text);
    if (obj.hyperlink != null) return String(obj.hyperlink);
    return "";
  }
  if (typeof value === "bigint") return value.toString();
  return String(value);
}

async function readSpreadsheetTable(file: File): Promise<string[][]> {
  if (!/\.(xlsx|xlsm)$/i.test(file.name)) {
    const text = await file.text();
    return parseCsv(text);
  }

  const ExcelJS = (await import("exceljs")).default;
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load((await file.arrayBuffer()) as never);
  } catch {
    throw new Error(
      "No se pudo leer el Excel. Ábrelo y guárdalo como .xlsx o .csv, y vuelve a intentarlo.",
    );
  }
  const sheet = workbook.worksheets[0];
  if (!sheet) throw new Error("El archivo no contiene hojas.");

  const rows: string[][] = [];
  const rowCount = Math.min(sheet.rowCount, 20_001);
  const colCount = Math.min(sheet.columnCount, 60);
  for (let r = 1; r <= rowCount; r += 1) {
    const row = sheet.getRow(r);
    const cells = Array.from({ length: colCount }, (_, index) =>
      excelCellText(row.getCell(index + 1).value),
    );
    while (cells.length > 0 && cells[cells.length - 1].trim() === "") cells.pop();
    if (cells.some((cell) => cell.trim() !== "")) rows.push(cells);
  }

  // La cabecera puede estar precedida por filas vacías o de título.
  const headerIndex = rows.findIndex(
    (row) => row.filter((cell) => cell.trim() !== "").length >= 2,
  );
  if (headerIndex > 0) rows.splice(0, headerIndex);
  return rows;
}

export function ImportProductsDialog({
  accountId,
  categories,
  products,
  onClose,
  onImported,
}: {
  accountId: string | null;
  categories: Category[];
  products: Product[];
  onClose: () => void;
  onImported: () => void;
}) {
  const [fileName, setFileName] = useState<string | null>(null);
  const [mode, setMode] = useState<"pos" | "drostig" | null>(null);
  const [parsed, setParsed] = useState<ParseProductsResult | null>(null);
  const [drostig, setDrostig] = useState<ParseDrostigResult | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);

  const ready = useMemo(
    () => (parsed ? parsed.rows.filter((row) => !row.error) : []),
    [parsed],
  );
  const failed = useMemo(
    () => (parsed ? parsed.rows.filter((row) => row.error) : []),
    [parsed],
  );
  const drostigReady = useMemo(
    () => (drostig ? drostig.rows.filter((row) => !row.error) : []),
    [drostig],
  );
  const drostigFailed = useMemo(
    () => (drostig ? drostig.rows.filter((row) => row.error) : []),
    [drostig],
  );
  const readyCount = mode === "drostig" ? drostigReady.length : ready.length;
  const newCategories = useMemo(() => {
    if (!parsed) return [];
    return [
      ...new Set(
        ready
          .filter((row) => row.categoryName && !row.categoryId)
          .map((row) => row.categoryName as string),
      ),
    ];
  }, [parsed, ready]);

  async function handleFile(file: File | null) {
    setResult(null);
    setParseError(null);
    setParsed(null);
    setDrostig(null);
    setMode(null);
    setFileName(null);
    if (!file) return;

    if (file.size > 4 * 1024 * 1024) {
      setParseError("El archivo supera 4 MB. Divídelo en partes.");
      return;
    }

    let table: string[][];
    try {
      table = await readSpreadsheetTable(file);
    } catch (error) {
      setParseError(
        error instanceof Error
          ? error.message
          : "No se pudo leer el archivo. Usa CSV o Excel (.xlsx).",
      );
      return;
    }
    if (table.length === 0) {
      setParseError("El archivo está vacío.");
      return;
    }

    // Plantilla Drostig: repuestos de moto para el marketplace.
    if (isDrostigHeader(table)) {
      const next = parseDrostigTable(table);
      if (next.missingColumns.length > 0) {
        setParseError(
          `Falta la columna obligatoria: ${next.missingColumns.join(", ")}. Descarga la plantilla Drostig para ver el formato.`,
        );
        return;
      }
      if (next.rows.length === 0) {
        setParseError("No hay filas de datos debajo de la cabecera.");
        return;
      }
      setFileName(file.name);
      setMode("drostig");
      setDrostig(next);
      return;
    }

    const next = parseProductsTable(
      table,
      categories.map((category) => ({ id: category.id, name: category.name })),
      products.map((product) => ({
        sku: product.sku,
        barcode: product.barcode,
      })),
    );

    if (next.missingColumns.length > 0) {
      setParseError(
        `Falta la columna obligatoria: ${next.missingColumns.join(", ")}. Descarga la plantilla para ver el formato.`,
      );
      return;
    }
    if (next.rows.length === 0) {
      setParseError("No hay filas de datos debajo de la cabecera.");
      return;
    }

    setFileName(file.name);
    setMode("pos");
    setParsed(next);
  }

  async function runImport() {
    if (!accountId) return;

    // --- Importación Drostig (repuestos de moto) ---
    if (mode === "drostig" && drostig) {
      const payload = toDrostigPayload(drostig.rows);
      if (payload.length === 0) {
        setParseError("No hay filas válidas para importar.");
        return;
      }

      setImporting(true);
      setParseError(null);
      setResult(null);
      const supabase = createClient();

      const BATCH = 100;
      let createdProducts = 0;
      let updatedProducts = 0;
      let listings = 0;
      let importError: string | undefined;

      for (let index = 0; index < payload.length; index += BATCH) {
        const chunk = payload.slice(index, index + BATCH);
        const { data, error } = await supabase.rpc("mkt_import_drostig", {
          p_rows: chunk,
        });
        if (error) {
          importError = error.message;
          break;
        }
        const response = (data ?? {}) as {
          created_products?: number | string;
          updated_products?: number | string;
          listings?: number | string;
        };
        createdProducts += toNumber(response.created_products);
        updatedProducts += toNumber(response.updated_products);
        listings += toNumber(response.listings);
      }

      setImporting(false);
      setResult({
        created: createdProducts,
        updated: updatedProducts,
        listings,
        skipped: drostig.rows.length - payload.length,
        stock: payload.length,
        categories: 0,
        template: "drostig",
        error: importError,
      });
      if (createdProducts + updatedProducts + listings > 0) onImported();
      return;
    }

    if (!parsed) return;
    const valid = parsed.rows.filter((row) => !row.error);
    if (valid.length === 0) {
      setParseError("No hay filas válidas para importar.");
      return;
    }

    setImporting(true);
    setParseError(null);
    setResult(null);
    const supabase = createClient();

    // 1. Categorías que el archivo menciona y todavía no existen.
    const missingNames = [
      ...new Set(
        valid
          .filter((row) => row.categoryName && !row.categoryId)
          .map((row) => row.categoryName as string),
      ),
    ];
    let categoryMap = new Map(
      categories.map((category) => [
        normalizeHeader(category.name),
        category.id,
      ]),
    );

    if (missingNames.length > 0) {
      const { error: categoryError } = await supabase
        .from("pos_categories")
        .upsert(
          missingNames.map((name, index) => ({
            account_id: accountId,
            name,
            color: CATEGORY_COLORS[index % CATEGORY_COLORS.length],
          })),
          { onConflict: "account_id,name", ignoreDuplicates: true },
        );
      if (categoryError) {
        setImporting(false);
        setParseError(
          `No se pudieron crear las categorías: ${categoryError.message}`,
        );
        return;
      }
      const { data: categoryRows } = await supabase
        .from("pos_categories")
        .select("id, name")
        .eq("account_id", accountId);
      categoryMap = new Map(
        (categoryRows ?? []).map((row: { id: string; name: string }) => [
          normalizeHeader(row.name),
          row.id,
        ]),
      );
    }

    // 2. Productos en lotes. El stock inicial entra después como un
    //    conteo de inventario, igual que cuando se crea uno a mano.
    const BATCH = 100;
    let created = 0;
    let insertError: string | null = null;
    const stockRows: { id: string; stock: number }[] = [];

    for (let index = 0; index < valid.length; index += BATCH) {
      const chunk = valid.slice(index, index + BATCH);
      const { data, error } = await supabase
        .from("pos_products")
        .insert(
          chunk.map((row) => ({
            account_id: accountId,
            name: row.name,
            sku: row.sku,
            barcode: row.barcode,
            description: row.description,
            kind: row.kind,
            unit: row.unit,
            cost_usd: row.cost,
            price_usd: row.price,
            stock: 0,
            min_stock: row.minStock,
            taxable: row.taxable,
            track_inventory: row.trackInventory,
            active: true,
            category_id:
              row.categoryId ??
              (row.categoryName
                ? (categoryMap.get(normalizeHeader(row.categoryName)) ?? null)
                : null),
          })),
        )
        .select("id, name");

      if (error) {
        insertError = error.message;
        break;
      }

      const inserted = (data ?? []) as { id: string; name: string }[];
      created += inserted.length;
      inserted.forEach((product, position) => {
        const source = chunk[position];
        if (
          source &&
          source.kind !== "service" &&
          toNumber(source.stock) > 0
        ) {
          stockRows.push({ id: product.id, stock: toNumber(source.stock) });
        }
      });
    }

    // 3. Stock inicial en un solo documento de inventario.
    let stockApplied = 0;
    let stockError: string | null = null;
    if (stockRows.length > 0) {
      const { error } = await supabase.rpc("pos_create_adjustment", {
        p_payload: {
          type: "count",
          note: `Importación CSV · ${stockRows.length} producto(s)`,
          items: stockRows.map((row) => ({
            product_id: row.id,
            value: row.stock,
          })),
        },
      });
      if (error) stockError = error.message;
      else stockApplied = stockRows.length;
    }

    setImporting(false);
    setResult({
      created,
      skipped: parsed.rows.length - valid.length,
      stock: stockApplied,
      categories: missingNames.length,
      error: insertError ?? stockError ?? undefined,
    });

    if (created > 0) onImported();
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/40 p-4 sm:items-center">
      <div className="my-6 w-full max-w-3xl rounded-2xl bg-white shadow-2xl">
        <div className="flex items-start justify-between border-b border-slate-100 px-5 py-4">
          <div>
            <h2 className="text-lg font-black text-slate-900">
              Importar productos
            </h2>
            <p className="text-xs text-slate-500">
              Sube un CSV o Excel. Se detecta si es la plantilla Drostig
              (repuestos de moto) o la general del POS, y se revisa antes de
              guardar.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 px-5 py-4">
          {!parsed && !drostig && !result ? (
            <>
              <label className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-slate-200 px-4 py-8 text-center hover:border-[#4338ca] hover:bg-indigo-50/30">
                <Upload className="h-6 w-6 text-slate-400" />
                <span className="text-sm font-bold text-slate-700">
                  Elige un archivo CSV o Excel
                </span>
                <span className="text-xs text-slate-500">
                  Hasta 4 MB (.csv o .xlsx). La primera fila son los títulos.
                </span>
                <input
                  type="file"
                  accept=".csv,text/csv,.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                  className="hidden"
                  onChange={(event) => {
                    void handleFile(event.target.files?.[0] ?? null);
                    event.target.value = "";
                  }}
                />
              </label>

              <div className="rounded-xl border border-teal-200 bg-teal-50/60 px-4 py-3 text-xs text-slate-600">
                <p className="font-bold text-slate-800">
                  Plantilla Drostig · repuestos de moto
                </p>
                <p className="mt-1 font-mono text-[10px] leading-relaxed text-slate-500">
                  {DROSTIG_IMPORT_HEADERS.join(" · ")}
                </p>
                <p className="mt-2">
                  Obligatorias: <strong>Nombre_Pieza</strong> y{" "}
                  <strong>Costo_Base_USD</strong>. En{" "}
                  <strong>Modelo_Año</strong> escribe modelo y años (ej.{" "}
                  <code>CB 150 2015-2020</code>). Marca{" "}
                  <strong>Es_Parte_Electrica</strong> con SI/NO. El precio al
                  cliente se calcula automáticamente: base × 1.04.
                </p>
                <button
                  type="button"
                  onClick={() =>
                    downloadCsv("plantilla-drostig-repuestos-moto.csv", templateDrostigRows())
                  }
                  className="mt-2 inline-flex items-center gap-1.5 text-xs font-bold text-teal-700 hover:underline"
                >
                  <Download className="h-3.5 w-3.5" />
                  Descargar plantilla Drostig
                </button>
              </div>

              <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-600">
                <p className="font-bold text-slate-700">
                  Plantilla general del POS
                </p>
                <p className="mt-1 font-mono text-[10px] leading-relaxed text-slate-500">
                  {IMPORT_HEADERS.join(" · ")}
                </p>
                <p className="mt-2">
                  Obligatorias: <strong>nombre</strong> y{" "}
                  <strong>precio</strong> (salvo insumos). Los números aceptan
                  coma o punto. Si una categoría no existe, se crea.
                </p>
                <button
                  type="button"
                  onClick={() => downloadCsv("plantilla-productos.csv", templateRows())}
                  className="mt-2 inline-flex items-center gap-1.5 text-xs font-bold text-[#4338ca] hover:underline"
                >
                  <Download className="h-3.5 w-3.5" />
                  Descargar plantilla general
                </button>
              </div>
            </>
          ) : null}

          {parseError ? (
            <p className="flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              {parseError}
            </p>
          ) : null}

          {parsed && !result ? (
            <>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-1 font-semibold text-slate-600">
                  <FileText className="h-3.5 w-3.5" />
                  {fileName}
                </span>
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 font-bold text-emerald-700">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {ready.length} listos
                </span>
                {failed.length > 0 ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-1 font-bold text-amber-700">
                    <AlertCircle className="h-3.5 w-3.5" />
                    {failed.length} con error
                  </span>
                ) : null}
                {newCategories.length > 0 ? (
                  <span className="rounded-full bg-indigo-50 px-2.5 py-1 font-bold text-[#4338ca]">
                    {newCategories.length} categoría(s) nueva(s)
                  </span>
                ) : null}
              </div>

              <div className="max-h-64 overflow-auto rounded-xl border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-slate-50 text-[10px] uppercase tracking-wide text-slate-500">
                    <tr>
                      <th className="px-3 py-2">Línea</th>
                      <th className="px-3 py-2">Nombre</th>
                      <th className="px-3 py-2">SKU</th>
                      <th className="px-3 py-2 text-right">Precio</th>
                      <th className="px-3 py-2 text-right">Stock</th>
                      <th className="px-3 py-2">Estado</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {parsed.rows.slice(0, 50).map((row) => (
                      <tr
                        key={row.line}
                        className={row.error ? "bg-amber-50/50" : undefined}
                      >
                        <td className="px-3 py-2 text-slate-400">{row.line}</td>
                        <td className="px-3 py-2 font-medium text-slate-700">
                          {row.name || "—"}
                        </td>
                        <td className="px-3 py-2 text-slate-500">
                          {row.sku ?? "—"}
                        </td>
                        <td className="px-3 py-2 text-right text-slate-600">
                          {formatUsd(row.price)}
                        </td>
                        <td className="px-3 py-2 text-right text-slate-600">
                          {row.stock}
                        </td>
                        <td className="px-3 py-2">
                          {row.error ? (
                            <span className="text-amber-700">{row.error}</span>
                          ) : (
                            <span className="text-emerald-700">Listo</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {parsed.rows.length > 50 ? (
                <p className="text-[11px] text-slate-400">
                  Vista previa de las primeras 50 filas. Se importarán{" "}
                  {parsed.rows.length}.
                </p>
              ) : null}
            </>
          ) : null}

          {drostig && !result ? (
            <>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="inline-flex items-center gap-1 rounded-full bg-teal-50 px-2.5 py-1 font-bold text-teal-700">
                  Drostig · repuestos de moto
                </span>
                <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-1 font-semibold text-slate-600">
                  <FileText className="h-3.5 w-3.5" />
                  {fileName}
                </span>
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 font-bold text-emerald-700">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {drostigReady.length} listos
                </span>
                {drostigFailed.length > 0 ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-1 font-bold text-amber-700">
                    <AlertCircle className="h-3.5 w-3.5" />
                    {drostigFailed.length} con error
                  </span>
                ) : null}
              </div>

              <p className="rounded-lg bg-slate-50 px-3 py-2 text-[11px] text-slate-500">
                Se crean o actualizan los productos del POS sin tocar su costo
                real. Cada pieza queda como listing del marketplace con su precio
                al cliente (base × 1.04); la publicación pública requiere además
                aprobación de Admin.
              </p>

              <div className="max-h-64 overflow-auto rounded-xl border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-slate-50 text-[10px] uppercase tracking-wide text-slate-500">
                    <tr>
                      <th className="px-3 py-2">Línea</th>
                      <th className="px-3 py-2">Pieza</th>
                      <th className="px-3 py-2">SKU</th>
                      <th className="px-3 py-2">Compatibilidad</th>
                      <th className="px-3 py-2 text-right">Costo base</th>
                      <th className="px-3 py-2 text-right">Cliente (+4%)</th>
                      <th className="px-3 py-2 text-right">Stock</th>
                      <th className="px-3 py-2">Estado</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {drostig.rows.slice(0, 50).map((row) => (
                      <tr
                        key={row.line}
                        className={row.error ? "bg-amber-50/50" : undefined}
                      >
                        <td className="px-3 py-2 text-slate-400">{row.line}</td>
                        <td className="px-3 py-2 font-medium text-slate-700">
                          {row.name || "—"}
                          {row.isElectrical ? (
                            <span className="ml-1 rounded bg-amber-100 px-1 py-0.5 text-[9px] font-bold text-amber-700">
                              ELÉCTRICA
                            </span>
                          ) : null}
                        </td>
                        <td className="px-3 py-2 text-slate-500">
                          {row.sku ?? "—"}
                        </td>
                        <td className="px-3 py-2 text-slate-500">
                          {[row.brand, row.model].filter(Boolean).join(" · ") || "—"}
                          {row.yearFrom || row.yearTo
                            ? ` (${row.yearFrom ?? ""}${row.yearFrom && row.yearTo && row.yearFrom !== row.yearTo ? "–" : ""}${row.yearFrom !== row.yearTo ? (row.yearTo ?? "") : ""})`
                            : ""}
                        </td>
                        <td className="px-3 py-2 text-right text-slate-600">
                          {formatUsd(row.basePriceUsd)}
                        </td>
                        <td className="px-3 py-2 text-right font-semibold text-teal-700">
                          {formatUsd(round2(row.basePriceUsd * 1.04))}
                        </td>
                        <td className="px-3 py-2 text-right text-slate-600">
                          {row.stock}
                        </td>
                        <td className="px-3 py-2">
                          {row.error ? (
                            <span className="text-amber-700">{row.error}</span>
                          ) : (
                            <span className="text-emerald-700">Listo</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {drostig.rows.length > 50 ? (
                <p className="text-[11px] text-slate-400">
                  Vista previa de las primeras 50 filas. Se importarán{" "}
                  {drostig.rows.length}.
                </p>
              ) : null}
            </>
          ) : null}

          {result ? (
            <div
              className={`rounded-xl px-4 py-4 text-sm ${
                result.error
                  ? "bg-amber-50 text-amber-800"
                  : "bg-emerald-50 text-emerald-800"
              }`}
            >
              <p className="font-bold">
                {result.template === "drostig"
                  ? result.created + (result.updated ?? 0) > 0
                    ? `${result.created} repuesto(s) nuevo(s), ${result.updated ?? 0} actualizado(s)`
                    : "No se importó ningún repuesto"
                  : result.created > 0
                    ? `${result.created} producto(s) importados`
                    : "No se importó ningún producto"}
              </p>
              <ul className="mt-1 space-y-0.5 text-xs">
                {result.template === "drostig" ? (
                  <>
                    <li>Listings de marketplace: {result.listings ?? 0}</li>
                    <li>Filas con error y omitidas: {result.skipped}</li>
                  </>
                ) : (
                  <>
                    <li>Con error y omitidos: {result.skipped}</li>
                    <li>Stock inicial aplicado: {result.stock}</li>
                    <li>Categorías nuevas: {result.categories}</li>
                  </>
                )}
                {result.error ? <li>Fallo: {result.error}</li> : null}
              </ul>
            </div>
          ) : null}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-slate-100 px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-3 py-2 text-sm font-semibold text-slate-500 hover:bg-slate-50"
          >
            {result ? "Cerrar" : "Cancelar"}
          </button>
          {(parsed || drostig) && !result && readyCount > 0 ? (
            <PosButton onClick={() => void runImport()} disabled={importing}>
              {importing ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Upload className="h-4 w-4" />
              )}
              Importar {readyCount}
            </PosButton>
          ) : null}
        </div>
      </div>
    </div>
  );
}
