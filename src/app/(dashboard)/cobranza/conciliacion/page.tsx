"use client";

// ============================================================
// /cobranza/conciliacion — conciliación bancaria (bloque 139).
//
// El administrador sube el estado de cuenta (CSV/Excel). Cada
// movimiento se cruza por referencia + monto + fecha contra los
// comprobantes pendientes. Solo los que coinciden de forma única se
// pueden aprobar en lote; los dudosos quedan visibles para revisión
// manual. Aprobar usa la misma RPC que la bandeja de comprobantes.
// ============================================================

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import {
  AlertTriangle,
  CheckCircle2,
  FileSpreadsheet,
  Landmark,
  Loader2,
  RefreshCw,
  Upload,
} from "lucide-react";

import { Panel } from "@/components/metrics/panel";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useAuth } from "@/hooks/use-auth";
import { formatDate, formatUsd } from "@/lib/collections/format";
import { formatRate } from "@/lib/collections/exchange";
import type { BankMovementStatus } from "@/lib/collections/bank-reconciliation";
import { formatBs } from "@/lib/pos/money";
import { cn } from "@/lib/utils";

type FilterStatus = BankMovementStatus | "all";

interface Movement {
  id: string;
  movement_date: string;
  reference: string | null;
  amount: number;
  currency: string;
  amount_original?: number | null;
  exchange_rate?: number | null;
  rate_date?: string | null;
  bank: string | null;
  description: string | null;
  status: BankMovementStatus;
  receipt_id: string | null;
  note: string | null;
  receipt: {
    id: string;
    debtor_name: string;
    amount: number;
    paid_at: string;
  } | null;
}

interface Statement {
  id: string;
  bank: string | null;
  file_name: string;
  row_count: number;
  matched_count: number;
  skipped_count: number;
  created_at: string;
}

interface Payload {
  movements: Movement[];
  statements: Statement[];
  counts: Record<BankMovementStatus, number>;
  migration_pending: boolean;
}

const STATUS_LABEL: Record<BankMovementStatus, string> = {
  pending: "Sin conciliar",
  matched: "Por aprobar",
  ambiguous: "Ambiguo",
  duplicate: "Duplicado",
  approved: "Aprobado",
  ignored: "Ignorado",
  error: "Error",
};

const STATUS_TONE: Record<BankMovementStatus, string> = {
  pending: "border-border bg-muted/40 text-muted-foreground",
  matched: "border-emerald-500/40 bg-emerald-500/10 text-emerald-300",
  ambiguous: "border-amber-500/40 bg-amber-500/10 text-amber-300",
  duplicate: "border-sky-500/40 bg-sky-500/10 text-sky-300",
  approved: "border-emerald-500/40 bg-emerald-500/15 text-emerald-200",
  ignored: "border-border bg-muted/40 text-muted-foreground",
  error: "border-red-500/40 bg-red-500/10 text-red-300",
};

const FILTERS: { value: FilterStatus; label: string }[] = [
  { value: "all", label: "Todos" },
  { value: "matched", label: "Por aprobar" },
  { value: "pending", label: "Sin conciliar" },
  { value: "ambiguous", label: "Ambiguos" },
  { value: "duplicate", label: "Duplicados" },
  { value: "approved", label: "Aprobados" },
  { value: "error", label: "Errores" },
];

export default function ConciliacionBancariaPage() {
  const { accountRole } = useAuth();
  const isAdmin = accountRole === "admin" || accountRole === "owner";

  const [data, setData] = useState<Payload | null>(null);
  const [status, setStatus] = useState<FilterStatus>("all");
  const [loading, setLoading] = useState(true);
  const [importing, setImporting] = useState(false);
  const [approving, setApproving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bank, setBank] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async (next: FilterStatus) => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/cobranza/conciliacion?status=${encodeURIComponent(next)}`
      );
      const json = (await response.json().catch(() => ({}))) as
        | Payload
        | { error?: string };
      if (!response.ok) {
        setError("error" in json ? json.error ?? "No se pudo cargar." : "No se pudo cargar.");
        return;
      }
      setData(json as Payload);
    } catch {
      setError("Sin conexión con el servidor.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isAdmin) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load("all");
  }, [isAdmin, load]);

  const movements = useMemo(() => data?.movements ?? [], [data?.movements]);
  const counts = data?.counts;

  const totalCount = useMemo(() => {
    if (!counts) return 0;
    return Object.values(counts).reduce((sum, value) => sum + value, 0);
  }, [counts]);

  const selectable = useMemo(
    () => movements.filter((movement) => movement.status === "matched"),
    [movements]
  );
  const allSelected =
    selectable.length > 0 && selectable.every((movement) => selected.has(movement.id));

  function changeFilter(next: FilterStatus) {
    setStatus(next);
    setSelected(new Set());
    void load(next);
  }

  function toggle(id: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleAll() {
    if (allSelected) {
      setSelected(new Set());
      return;
    }
    setSelected(new Set(selectable.map((movement) => movement.id)));
  }

  async function handleImport(event: React.FormEvent) {
    event.preventDefault();
    const file = fileRef.current?.files?.[0];
    if (!file) {
      toast.error("Elige el archivo del estado de cuenta.");
      return;
    }

    setImporting(true);
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("bank", bank);

      const response = await fetch("/api/cobranza/conciliacion/import", {
        method: "POST",
        body: form,
      });
      const json = (await response.json().catch(() => ({}))) as {
        imported?: number;
        matched?: number;
        skipped?: number;
        skipped_no_rate?: number;
        error?: string;
      };

      if (!response.ok) {
        toast.error(json.error ?? "No se pudo importar el estado de cuenta.");
        return;
      }

      toast.success(
        `Importados ${json.imported ?? 0} movimientos · ${
          json.matched ?? 0
        } listos para aprobar`
      );
      if ((json.skipped_no_rate ?? 0) > 0) {
        toast.warning(
          `${json.skipped_no_rate} movimiento(s) en bolívares se omitieron porque no hay tasa para su fecha. Carga la tasa y vuelve a importar.`
        );
      }
      if (fileRef.current) fileRef.current.value = "";
      setStatus("matched");
      setSelected(new Set());
      await load("matched");
    } catch {
      toast.error("Sin conexión con el servidor.");
    } finally {
      setImporting(false);
    }
  }

  async function approve(body: { movement_ids?: string[]; all?: boolean }) {
    setApproving(true);
    try {
      const response = await fetch("/api/cobranza/conciliacion/approve", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = (await response.json().catch(() => ({}))) as {
        approved?: number;
        failed?: number;
        error?: string;
      };

      if (!response.ok) {
        toast.error(json.error ?? "No se pudo aprobar.");
        return;
      }

      toast.success(
        `${json.approved ?? 0} aprobados${
          json.failed ? ` · ${json.failed} con error` : ""
        }`
      );
      setSelected(new Set());
      await load(status);
    } catch {
      toast.error("Sin conexión con el servidor.");
    } finally {
      setApproving(false);
    }
  }

  if (!isAdmin) {
    return (
      <div className="rounded-xl border border-border bg-card px-4 py-10 text-center text-sm text-muted-foreground">
        Solo un administrador puede conciliar pagos.
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold text-foreground">
            <Landmark className="h-5 w-5 text-primary" />
            Conciliación bancaria
          </h1>
          <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
            Sube el estado de cuenta del banco y cruza cada movimiento con los
            comprobantes pendientes. Solo se aprueban los que coinciden por
            referencia, monto y fecha.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/cobranza/comprobantes"
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            Ver comprobantes
          </Link>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void load(status)}
            disabled={loading}
          >
            {loading ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : (
              <RefreshCw className="mr-2 h-4 w-4" />
            )}
            Actualizar
          </Button>
        </div>
      </div>

      {data?.migration_pending ? (
        <div className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <p>
            Falta aplicar la migración{" "}
            <span className="font-medium">
              139_collection_bank_reconciliation.sql
            </span>{" "}
            en la base de datos. La pantalla quedará vacía hasta entonces.
          </p>
        </div>
      ) : null}

      {error ? (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-300">
          {error}
        </div>
      ) : null}

      <Panel
        title={
          <span className="inline-flex items-center gap-2">
            <Upload className="h-4 w-4 text-primary" />
            Importar estado de cuenta
          </span>
        }
        subtitle="CSV o Excel · columnas Fecha, Referencia y Crédito/Monto"
      >
        <form onSubmit={handleImport} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_220px_auto] sm:items-end">
            <div className="space-y-1.5">
              <Label htmlFor="bank-file">Archivo</Label>
              <Input
                id="bank-file"
                ref={fileRef}
                type="file"
                accept=".csv,.xlsx,.txt"
                disabled={importing}
                className="cursor-pointer"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="bank-name">Banco</Label>
              <Input
                id="bank-name"
                value={bank}
                onChange={(event) => setBank(event.target.value)}
                placeholder="Banesco, Mercantil…"
                maxLength={80}
                disabled={importing}
              />
            </div>
            <Button type="submit" disabled={importing}>
              {importing ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <FileSpreadsheet className="mr-2 h-4 w-4" />
              )}
              Importar
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            Solo se cruzan movimientos en USD. Los débitos y las filas sin
            fecha o monto se descartan. Reimportar el mismo archivo no duplica
            movimientos.
          </p>
        </form>
      </Panel>

      <Panel
        title="Movimientos importados"
        subtitle={`${totalCount} movimiento${totalCount === 1 ? "" : "s"} en total`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={selected.size === 0 || approving}
              onClick={() => void approve({ movement_ids: [...selected] })}
            >
              {approving ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <CheckCircle2 className="mr-2 h-4 w-4" />
              )}
              Aprobar seleccionados ({selected.size})
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={(counts?.matched ?? 0) === 0 || approving}
              onClick={() => void approve({ all: true })}
            >
              {approving ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <CheckCircle2 className="mr-2 h-4 w-4" />
              )}
              Aprobar todos los conciliados
            </Button>
          </div>
        }
      >
        <div className="mb-3 flex flex-wrap gap-1.5">
          {FILTERS.map((filter) => {
            const count =
              filter.value === "all" ? totalCount : counts?.[filter.value] ?? 0;
            return (
              <button
                key={filter.value}
                type="button"
                onClick={() => changeFilter(filter.value)}
                className={cn(
                  "rounded-full border px-3 py-1 text-xs transition-colors",
                  status === filter.value
                    ? "border-primary/50 bg-primary/15 text-foreground"
                    : "border-border bg-muted/40 text-muted-foreground hover:text-foreground"
                )}
              >
                {filter.label}
                <span className="ml-1.5 text-[10px] opacity-70">{count}</span>
              </button>
            );
          })}
        </div>

        {loading ? (
          <div className="flex items-center justify-center py-10 text-sm text-muted-foreground">
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            Cargando movimientos…
          </div>
        ) : movements.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">
            No hay movimientos en este filtro. Importa un estado de cuenta para
            empezar.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-8">
                    <input
                      type="checkbox"
                      aria-label="Seleccionar todos los conciliados"
                      checked={allSelected}
                      onChange={toggleAll}
                      disabled={selectable.length === 0}
                      className="h-3.5 w-3.5 accent-primary"
                    />
                  </TableHead>
                  <TableHead>Fecha</TableHead>
                  <TableHead>Referencia</TableHead>
                  <TableHead className="text-right">Monto</TableHead>
                  <TableHead>Estado</TableHead>
                  <TableHead>Comprobante</TableHead>
                  <TableHead>Nota</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {movements.map((movement) => (
                  <TableRow key={movement.id}>
                    <TableCell>
                      {movement.status === "matched" ? (
                        <input
                          type="checkbox"
                          aria-label={`Seleccionar movimiento ${movement.reference ?? movement.id}`}
                          checked={selected.has(movement.id)}
                          onChange={() => toggle(movement.id)}
                          className="h-3.5 w-3.5 accent-primary"
                        />
                      ) : null}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-xs">
                      {formatDate(movement.movement_date)}
                    </TableCell>
                    <TableCell className="font-mono text-xs">
                      {movement.reference ?? "—"}
                    </TableCell>
                    <TableCell className="text-right text-xs font-medium tabular-nums">
                      <span className="block">{formatUsd(movement.amount)}</span>
                      {movement.currency === "VES" &&
                      Number(movement.amount_original) > 0 ? (
                        <span className="block text-[10px] font-normal text-muted-foreground">
                          {formatBs(Number(movement.amount_original))}
                          {Number(movement.exchange_rate) > 0
                            ? ` · tasa ${formatRate(movement.exchange_rate)}`
                            : ""}
                        </span>
                      ) : null}
                    </TableCell>
                    <TableCell>
                      <span
                        className={cn(
                          "inline-flex rounded-full border px-2 py-0.5 text-[11px] font-medium",
                          STATUS_TONE[movement.status]
                        )}
                      >
                        {STATUS_LABEL[movement.status]}
                      </span>
                    </TableCell>
                    <TableCell className="text-xs">
                      {movement.receipt ? (
                        <span>
                          {movement.receipt.debtor_name}
                          <span className="text-muted-foreground">
                            {" "}
                            · {formatUsd(movement.receipt.amount)}
                          </span>
                        </span>
                      ) : (
                        "—"
                      )}
                    </TableCell>
                    <TableCell className="max-w-[260px] text-xs text-muted-foreground">
                      {movement.note ?? movement.description ?? "—"}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </Panel>

      <Panel
        title="Importaciones recientes"
        subtitle="Últimos estados de cuenta cargados"
      >
        {(data?.statements ?? []).length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Todavía no has importado ningún estado de cuenta.
          </p>
        ) : (
          <ul className="divide-y divide-border">
            {data?.statements.map((statement) => (
              <li
                key={statement.id}
                className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
              >
                <div className="min-w-0">
                  <p className="truncate font-medium text-foreground">
                    {statement.bank ?? "Banco"} · {statement.file_name}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {formatDate(statement.created_at)} ·{" "}
                    {statement.row_count} movimiento
                    {statement.row_count === 1 ? "" : "s"}
                    {statement.skipped_count > 0
                      ? ` · ${statement.skipped_count} omitidos`
                      : ""}
                  </p>
                </div>
                <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] text-emerald-300">
                  {statement.matched_count} conciliados
                </span>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}
