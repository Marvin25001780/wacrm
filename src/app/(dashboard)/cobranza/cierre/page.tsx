"use client";

// ============================================================
// /cobranza/cierre — cierre diario en dos monedas (bloque 143).
//
// Une lo que ya existe: pagos aplicados, comprobantes aprobados y
// movimientos del banco del día operativo de Venezuela. Es una
// lectura: no mueve saldos ni crea un libro paralelo.
// ============================================================

import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  Banknote,
  CalendarDays,
  Download,
  Landmark,
  Loader2,
  Receipt,
  Wallet,
} from "lucide-react";

import { EmptyState } from "@/components/dashboard/empty-state";
import { MetricCard } from "@/components/dashboard/metric-card";
import { SkeletonCard } from "@/components/dashboard/skeleton";
import { Panel } from "@/components/metrics/panel";
import { Button } from "@/components/ui/button";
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
import {
  type DailyClosePayload,
} from "@/lib/collections/daily-close";
import { formatDate, formatUsd, todayIso } from "@/lib/collections/format";
import { moneySecondaryLabel } from "@/lib/collections/exchange";
import { exportToCsv } from "@/lib/export/csv";
import { formatBs } from "@/lib/pos/money";
import { COLLECTION_PAYMENT_METHODS, labelFor } from "@/types/collections";

export default function CierreDiarioPage() {
  const [date, setDate] = useState(todayIso());
  const [data, setData] = useState<DailyClosePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (day: string) => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/cobranza/cierre?date=${encodeURIComponent(day)}`,
      );
      const json = (await response.json().catch(() => ({}))) as
        | DailyClosePayload
        | { error?: string };
      if (!response.ok) {
        throw new Error(
          ("error" in json && json.error) || "No se pudo cargar el cierre.",
        );
      }
      setData(json as DailyClosePayload);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "No se pudo cargar el cierre.";
      setError(message);
      toast.error(message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load(date);
  }, [date, load]);

  const totals = data?.totals;
  const hasData = Boolean(
    totals &&
      (totals.payments > 0 ||
        totals.receiptsVes > 0 ||
        totals.receiptsUsd > 0 ||
        totals.movements > 0),
  );

  const breakdowns = useMemo(
    () =>
      totals
        ? [
            { title: "Por método", rows: totals.byMethod },
            { title: "Por origen", rows: totals.bySource },
            { title: "Por gestor", rows: totals.byAgent },
          ]
        : [],
    [totals],
  );

  function exportCsv() {
    if (!data) return;
    exportToCsv(
      `cierre-cobranza-${data.date}.csv`,
      ["Deudor", "Monto USD", "Método", "Referencia", "Origen", "Gestor"],
      data.payments.map((payment) => [
        payment.debtor_name ?? "Deudor",
        Number(payment.amount || 0).toFixed(2),
        payment.method
          ? labelFor(COLLECTION_PAYMENT_METHODS, payment.method)
          : "—",
        payment.reference ?? "",
        payment.source ?? "manual",
        payment.agent_name ?? "",
      ]),
      { delimiter: ";", bom: true },
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-foreground">
            Cierre diario
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Pagos aplicados, comprobantes aprobados y movimientos del banco del
            día operativo de Venezuela.
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <div>
            <Label htmlFor="cierre-date" className="text-xs">
              Día
            </Label>
            <Input
              id="cierre-date"
              type="date"
              value={date}
              max={todayIso()}
              onChange={(event) => {
                if (event.target.value) setDate(event.target.value);
              }}
              className="w-44"
            />
          </div>
          <Button type="button" variant="outline" onClick={() => void load(date)}>
            <CalendarDays className="mr-2 h-4 w-4" />
            Actualizar
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={exportCsv}
            disabled={!data || data.payments.length === 0}
          >
            <Download className="mr-2 h-4 w-4" />
            CSV de pagos
          </Button>
        </div>
      </div>

      {loading && !data ? (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {Array.from({ length: 4 }).map((_, index) => (
              <SkeletonCard key={index} />
            ))}
          </div>
          <SkeletonCard className="h-72" />
        </div>
      ) : error && !data ? (
        <div className="rounded-xl border border-red-500/30 bg-red-500/5 p-6">
          <p className="text-sm text-destructive">{error}</p>
          <Button
            type="button"
            variant="outline"
            className="mt-4"
            onClick={() => void load(date)}
          >
            Reintentar
          </Button>
        </div>
      ) : !data || !totals ? (
        <EmptyState
          icon={Wallet}
          title="Sin cierre para mostrar"
          hint="Elige un día y vuelve a cargar."
        />
      ) : (
        <>
          {(!data.availability.receipts || !data.availability.movements) && (
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 text-sm text-warning">
              {!data.availability.receipts &&
                "La tabla de comprobantes no está disponible en esta base. "}
              {!data.availability.movements &&
                "La conciliación bancaria no está aplicada en esta base. "}
              Las cifras de pagos siguen siendo válidas.
            </div>
          )}

          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <MetricCard
              title="Total aplicado (USD)"
              value={formatUsd(totals.totalUsd)}
              icon={Wallet}
              subtitle={`${totals.payments} pago(s) · incluye el equivalente en USD de los cobros en Bs`}
            />
            <MetricCard
              title="Cobrado en bolívares"
              value={formatBs(totals.bsCollected)}
              icon={Banknote}
              subtitle={
                totals.receiptsVes > 0
                  ? `Equivale a ${formatUsd(totals.bsUsdEquivalent)}`
                  : "Sin comprobantes en Bs"
              }
            />
            <MetricCard
              title="Comprobantes aprobados"
              value={String(totals.receiptsVes + totals.receiptsUsd)}
              icon={Receipt}
              subtitle={`${totals.receiptsVes} en Bs · ${totals.receiptsUsd} en USD`}
            />
            <MetricCard
              title="Pendientes"
              value={String(
                totals.pendingReceipts + totals.pendingMovements,
              )}
              icon={Landmark}
              subtitle={`${totals.pendingReceipts} comprobante(s) por revisar · ${totals.pendingMovements} movimiento(s) sin conciliar`}
            />
          </div>

          {!hasData ? (
            <div className="rounded-xl border border-border bg-card p-6">
              <EmptyState
                icon={CalendarDays}
                title={`Sin movimientos el ${formatDate(date)}`}
                hint="No hubo pagos, comprobantes aprobados ni movimientos bancarios ese día."
              />
            </div>
          ) : (
            <>
              <Panel
                title={`Pagos aplicados · ${formatDate(date)}`}
                subtitle={`${data.payments.length} pago(s) por ${formatUsd(totals.totalUsd)}`}
                bodyClassName="p-0"
              >
                {data.payments.length === 0 ? (
                  <div className="p-5 text-sm text-muted-foreground">
                    Sin pagos registrados ese día.
                  </div>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Deudor</TableHead>
                        <TableHead>Método</TableHead>
                        <TableHead>Referencia</TableHead>
                        <TableHead>Origen</TableHead>
                        <TableHead>Gestor</TableHead>
                        <TableHead className="text-right">Monto</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {data.payments.map((payment) => (
                        <TableRow key={payment.id}>
                          <TableCell className="font-medium">
                            {payment.debtor_name ?? "Deudor"}
                          </TableCell>
                          <TableCell className="text-muted-foreground">
                            {payment.method
                              ? labelFor(
                                  COLLECTION_PAYMENT_METHODS,
                                  payment.method,
                                )
                              : "—"}
                          </TableCell>
                          <TableCell className="text-muted-foreground">
                            {payment.reference ?? "—"}
                          </TableCell>
                          <TableCell className="text-muted-foreground">
                            {payment.source ?? "manual"}
                          </TableCell>
                          <TableCell className="text-muted-foreground">
                            {payment.agent_name ?? "—"}
                          </TableCell>
                          <TableCell className="text-right tabular-nums">
                            {formatUsd(Number(payment.amount) || 0)}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </Panel>

              <Panel
                title="Comprobantes aprobados"
                subtitle={
                  data.availability.receipts
                    ? "Incluye el monto original en bolívares y la tasa aplicada."
                    : "La tabla de comprobantes no está disponible."
                }
                bodyClassName="p-0"
              >
                {!data.availability.receipts ? (
                  <div className="p-5 text-sm text-muted-foreground">
                    Aplica las migraciones de comprobantes para ver este
                    detalle.
                  </div>
                ) : data.receipts.length === 0 ? (
                  <div className="p-5 text-sm text-muted-foreground">
                    Sin comprobantes aprobados ese día.
                  </div>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Deudor</TableHead>
                        <TableHead>Referencia</TableHead>
                        <TableHead>Moneda</TableHead>
                        <TableHead className="text-right">Monto</TableHead>
                        <TableHead>Equivalente</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {data.receipts.map((receipt) => (
                        <TableRow key={receipt.id}>
                          <TableCell className="font-medium">
                            {receipt.debtor_name ?? "Deudor"}
                          </TableCell>
                          <TableCell className="text-muted-foreground">
                            {receipt.reference ?? "—"}
                          </TableCell>
                          <TableCell className="text-muted-foreground">
                            {receipt.currency === "VES"
                              ? "Bs"
                              : receipt.currency ?? "USD"}
                          </TableCell>
                          <TableCell className="text-right tabular-nums">
                            {receipt.currency === "VES"
                              ? formatBs(Number(receipt.amount_original) || 0)
                              : formatUsd(Number(receipt.amount) || 0)}
                          </TableCell>
                          <TableCell className="text-muted-foreground">
                            {moneySecondaryLabel(receipt) ?? "—"}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </Panel>

              <div className="grid gap-4 lg:grid-cols-3">
                {breakdowns.map((breakdown) => (
                  <Panel
                    key={breakdown.title}
                    title={breakdown.title}
                    subtitle="Equivalente en USD de los pagos aplicados"
                  >
                    {breakdown.rows.length === 0 ? (
                      <p className="text-sm text-muted-foreground">Sin datos.</p>
                    ) : (
                      <div className="space-y-3">
                        {breakdown.rows.map((row) => (
                          <div
                            key={row.key}
                            className="flex items-center justify-between gap-3 text-sm"
                          >
                            <div className="min-w-0">
                              <p className="truncate text-foreground">
                                {row.label}
                              </p>
                              <p className="text-xs text-muted-foreground">
                                {row.count} pago(s)
                              </p>
                            </div>
                            <span className="tabular-nums">
                              {formatUsd(row.amount)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </Panel>
                ))}
              </div>

              {totals.movements > 0 && (
                <Panel
                  title="Movimientos del banco"
                  subtitle={`${totals.movements} movimiento(s) cargado(s) ese día`}
                >
                  <p className="text-sm text-muted-foreground">
                    {totals.pendingMovements > 0
                      ? `${totals.pendingMovements} siguen sin conciliar.`
                      : "Todos los movimientos del día están conciliados."}
                  </p>
                </Panel>
              )}
            </>
          )}
        </>
      )}

      {loading && data && (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="h-3 w-3 animate-spin" />
          Actualizando…
        </p>
      )}
    </div>
  );
}
