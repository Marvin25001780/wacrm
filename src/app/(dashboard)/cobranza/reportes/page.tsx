"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  AlertTriangle,
  BarChart3,
  Download,
  Handshake,
  RefreshCw,
  TrendingUp,
  Wallet,
} from "lucide-react";

import { EmptyState } from "@/components/dashboard/empty-state";
import { MetricCard } from "@/components/dashboard/metric-card";
import { SkeletonCard } from "@/components/dashboard/skeleton";
import { ContactabilityPanel } from "@/components/collections/contactability-panel";
import { DebtorConversations } from "@/components/collections/debtor-conversations";
import { Panel } from "@/components/metrics/panel";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { loadMemberNames } from "@/lib/account/members";
import { agingRows } from "@/lib/collections/aging";
import { agingMissesInstallments, hasReportData } from "@/lib/collections/reporting";
import { CONTACT_DAYS } from "@/lib/collections/contactability";
import { exportToCsv } from "@/lib/export/csv";
import {
  formatDate,
  formatPercent,
  formatUsd,
  todayIso,
} from "@/lib/collections/format";
import {
  COLLECTION_PROMISE_STATUSES,
  type CollectionAgingRow,
  type CollectionAgentPerformanceRow,
  type CollectionCommissionRow,
  type CollectionContactabilityRow,
  type CollectionDailyRecoveryRow,
  type CollectionPromiseStatsRow,
} from "@/types/collections";
import { cn } from "@/lib/utils";

function sinceIso(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() - days);
  return date.toISOString().slice(0, 10);
}

interface ReportCounts {
  debtors: number;
  pendingInstallments: number;
  payments: number;
}

export default function ReportesPage() {
  const supabase = createClient();
  const { accountId, account } = useAuth();

  const [aging, setAging] = useState<CollectionAgingRow | null>(null);
  const [promiseStats, setPromiseStats] = useState<CollectionPromiseStatsRow[]>([]);
  const [recovery, setRecovery] = useState<CollectionDailyRecoveryRow[]>([]);
  const [agents, setAgents] = useState<CollectionAgentPerformanceRow[]>([]);
  const [commissions, setCommissions] = useState<CollectionCommissionRow[]>([]);
  const [contactability, setContactability] = useState<
    CollectionContactabilityRow[]
  >([]);
  const [members, setMembers] = useState<Record<string, string>>({});
  const [counts, setCounts] = useState<ReportCounts | null>(null);
  const [loading, setLoading] = useState(true);
  const [failedBlocks, setFailedBlocks] = useState<string[]>([]);

  const load = useCallback(async () => {
    if (!accountId) return;
    setLoading(true);
    const since = sinceIso(30);
    const sinceMonth = `${todayIso().slice(0, 7)}-01`;

    // La 130 es informativa: si la función no está aplicada, el resto
    // de los reportes sigue cargando.
    const contactabilityPromise = supabase.rpc("collection_contactability", {
      p_account_id: accountId,
      p_days: CONTACT_DAYS,
    });

    // Cada vista agrega por cuenta: sin `account_id` una persona con
    // acceso a más de un negocio vería la suma de todos y `maybeSingle`
    // fallaría por haber más de una fila.
    const [
      agingRes,
      promisesRes,
      recoveryRes,
      agentsRes,
      commissionsRes,
      contactabilityRes,
      debtorsCountRes,
      installmentsCountRes,
      paymentsCountRes,
    ] = await Promise.all([
      supabase
        .from("v_collection_aging")
        .select("*")
        .eq("account_id", accountId)
        .maybeSingle(),
      supabase
        .from("v_collection_promise_stats")
        .select("*")
        .eq("account_id", accountId),
      supabase
        .from("v_collection_daily_recovery")
        .select("*")
        .eq("account_id", accountId)
        .gte("paid_at", since)
        .order("paid_at", { ascending: false }),
      supabase
        .from("v_collection_agent_performance")
        .select("*")
        .eq("account_id", accountId),
      supabase
        .from("v_collection_commissions")
        .select("*")
        .eq("account_id", accountId)
        .gte("month", sinceMonth)
        .limit(200),
      contactabilityPromise,
      // Conteos para explicar el estado vacío: sin ellos la página solo
      // decía "Sin datos" y no había forma de saber si era un negocio
      // sin cartera o un reporte que no estaba contando lo importado.
      supabase
        .from("collection_debtors")
        .select("id", { count: "exact", head: true })
        .eq("account_id", accountId),
      supabase
        .from("collection_installments")
        .select("id", { count: "exact", head: true })
        .eq("account_id", accountId)
        .in("status", ["pending", "partial"]),
      supabase
        .from("collection_payments")
        .select("id", { count: "exact", head: true })
        .eq("account_id", accountId),
    ]);

    setLoading(false);

    // Un bloque caído no debe esconder los demás: se pinta lo que llegó
    // y se avisa exactamente qué falta.
    const failed: string[] = [];
    if (agingRes.error) failed.push("Aging");
    if (promisesRes.error) failed.push("Acuerdos");
    if (recoveryRes.error) failed.push("Recuperación");
    if (agentsRes.error) failed.push("Gestión por gestor");
    if (commissionsRes.error) failed.push("Comisiones");
    setFailedBlocks(failed);

    if (failed.length > 0) {
      console.error("[cobranza/reportes] bloques con error", {
        aging: agingRes.error,
        promises: promisesRes.error,
        recovery: recoveryRes.error,
        agents: agentsRes.error,
        commissions: commissionsRes.error,
      });
      toast.error(`No se pudo cargar: ${failed.join(", ")}`);
    }

    setAging((agingRes.data ?? null) as CollectionAgingRow | null);
    setPromiseStats((promisesRes.data ?? []) as CollectionPromiseStatsRow[]);
    setRecovery((recoveryRes.data ?? []) as CollectionDailyRecoveryRow[]);
    setAgents((agentsRes.data ?? []) as CollectionAgentPerformanceRow[]);
    setCommissions((commissionsRes.data ?? []) as CollectionCommissionRow[]);

    if (
      contactabilityRes.error &&
      !["42883", "42P01", "42703", "PGRST202", "PGRST205"].includes(
        contactabilityRes.error.code ?? "",
      )
    ) {
      console.warn(
        "[cobranza/reportes] contactabilidad:",
        contactabilityRes.error.message,
      );
    }
    setContactability(
      (contactabilityRes.data ?? []) as CollectionContactabilityRow[],
    );

    const countsFailed =
      debtorsCountRes.error || installmentsCountRes.error || paymentsCountRes.error;
    setCounts(
      countsFailed
        ? null
        : {
            debtors: debtorsCountRes.count ?? 0,
            pendingInstallments: installmentsCountRes.count ?? 0,
            payments: paymentsCountRes.count ?? 0,
          },
    );

    const profileMap = await loadMemberNames(supabase);
    setMembers(profileMap);
  }, [supabase, accountId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load, accountId]);

  const buckets = useMemo(
    () => ({
      current: Number(aging?.current ?? 0),
      d1_30: Number(aging?.d1_30 ?? 0),
      d31_60: Number(aging?.d31_60 ?? 0),
      d61_90: Number(aging?.d61_90 ?? 0),
      d90_plus: Number(aging?.d90_plus ?? 0),
      total:
        Number(aging?.current ?? 0) +
        Number(aging?.d1_30 ?? 0) +
        Number(aging?.d31_60 ?? 0) +
        Number(aging?.d61_90 ?? 0) +
        Number(aging?.d90_plus ?? 0),
    }),
    [aging],
  );

  const summary = useMemo(() => {
    const recovered = recovery.reduce((sum, row) => sum + Number(row.recovered || 0), 0);
    const pending = promiseStats
      .filter((row) => row.status === "pending" || row.status === "partial")
      .reduce((sum, row) => sum + Number(row.count || 0), 0);
    const kept = promiseStats
      .filter((row) => row.status === "kept")
      .reduce((sum, row) => sum + Number(row.count || 0), 0);
    const broken = promiseStats
      .filter((row) => row.status === "broken")
      .reduce((sum, row) => sum + Number(row.count || 0), 0);
    const partial = promiseStats
      .filter((row) => row.status === "partial")
      .reduce((sum, row) => sum + Number(row.count || 0), 0);
    const resolved = kept + broken + partial;

    return {
      total: buckets.total,
      overdue: buckets.total - buckets.current,
      recovered,
      pending,
      kept,
      broken,
      partial,
      effectiveness: resolved > 0 ? (kept / resolved) * 100 : 0,
      commission: commissions.reduce((sum, row) => sum + Number(row.commission || 0), 0),
      payments: recovery.reduce((sum, row) => sum + Number(row.payments || 0), 0),
    };
  }, [buckets, commissions, promiseStats, recovery]);

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {Array.from({ length: 4 }).map((_, index) => (
            <SkeletonCard key={index} />
          ))}
        </div>
        <SkeletonCard className="h-80" />
      </div>
    );
  }

  const hasData = hasReportData({
    aging,
    recoveryRows: recovery.length,
    promiseStatsRows: promiseStats.length,
    debtors: counts?.debtors ?? null,
    pendingInstallments: counts?.pendingInstallments ?? null,
  });

  const agingAlone = agingMissesInstallments({
    agingTotal: buckets.total,
    pendingInstallments: counts?.pendingInstallments ?? null,
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-foreground">Analítica de cobranza</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Aging, recuperación, acuerdos y productividad de los últimos 30 días.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={() =>
              exportToCsv(
                "aging-cobranza.csv",
                ["Tramo", "Saldo USD"],
                agingRows(buckets).map((row) => [row.label, row.value.toFixed(2)]),
              )
            }
          >
            <Download className="mr-2 h-4 w-4" />
            Aging CSV
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() =>
              exportToCsv(
                "recuperacion-cobranza.csv",
                ["Fecha", "Pagos", "Recuperado USD"],
                recovery.map((row) => [
                  row.paid_at,
                  String(row.payments),
                  Number(row.recovered || 0).toFixed(2),
                ]),
              )
            }
          >
            <Download className="mr-2 h-4 w-4" />
            Recuperación CSV
          </Button>
        </div>
      </div>

      {failedBlocks.length > 0 ? (
        <div className="flex flex-wrap items-start gap-3 rounded-xl border border-destructive/30 bg-destructive/5 p-4">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-destructive" />
          <div className="min-w-48 flex-1">
            <p className="text-sm font-medium text-foreground">
              No se pudo cargar: {failedBlocks.join(", ")}
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              El resto de los bloques sí se actualizó. Si el problema sigue,
              revisa que las migraciones de cobranza estén aplicadas en Supabase.
            </p>
          </div>
          <Button type="button" variant="outline" size="sm" onClick={load}>
            <RefreshCw className="mr-2 h-4 w-4" />
            Reintentar
          </Button>
        </div>
      ) : null}

      {!hasData && failedBlocks.length === 0 ? (
        <div className="rounded-xl border border-border bg-card p-6">
          <EmptyState
            icon={BarChart3}
            title="Sin datos para reportar"
            hint={
              counts
                ? `El negocio activo (${account?.name ?? "sin nombre"}) no tiene deudores, cuotas pendientes ni pagos: ${counts.debtors} deudores, ${counts.pendingInstallments} cuotas abiertas y ${counts.payments} pagos. Si importaste la cartera en otro espacio, cámbialo arriba.`
                : "Cuando existan deudores, cuotas y pagos, aquí verás el aging, la recuperación y el cumplimiento de PTP."
            }
          />
          <div className="mt-3 flex justify-center">
            <Button type="button" variant="outline" size="sm" onClick={load}>
              <RefreshCw className="mr-2 h-4 w-4" />
              Volver a cargar
            </Button>
          </div>
        </div>
      ) : (
        <>
          {agingAlone ? (
            <div className="flex flex-wrap items-start gap-3 rounded-xl border border-amber-500/30 bg-amber-500/5 p-4">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-500" />
              <div className="min-w-48 flex-1">
                <p className="text-sm font-medium text-foreground">
                  El aging llegó en cero
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Este negocio tiene {counts?.pendingInstallments} cuotas abiertas
                  que el reporte no está contando. Vuelve a cargar la página; si
                  persiste, avisa para revisar la vista de aging en Supabase.
                </p>
              </div>
            </div>
          ) : null}
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <MetricCard
              title="Cartera total"
              value={formatUsd(summary.total)}
              icon={Wallet}
              subtitle="Saldo pendiente"
            />
            <MetricCard
              title="Cartera vencida"
              value={formatUsd(summary.overdue)}
              icon={AlertTriangle}
              subtitle={
                summary.total > 0
                  ? `${((summary.overdue / summary.total) * 100).toFixed(1)}% del total`
                  : "Sin saldo"
              }
            />
            <MetricCard
              title="Recuperado 30 días"
              value={formatUsd(summary.recovered)}
              icon={TrendingUp}
              subtitle={`${summary.payments} pagos`}
            />
            <MetricCard
              title="Efectividad PTP"
              value={formatPercent(summary.effectiveness)}
              icon={Handshake}
              subtitle={`${summary.kept} cumplidas · ${summary.broken} rotas`}
            />
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <Panel title="Aging de cartera" subtitle="Distribución del saldo por mora">
              <div className="space-y-3">
                {agingRows(buckets).map((row) => {
                  const pct = buckets.total > 0 ? (row.value / buckets.total) * 100 : 0;
                  return (
                    <div key={row.key}>
                      <div className="flex items-center justify-between text-sm">
                        <span className="text-muted-foreground">{row.label}</span>
                        <span className="font-medium tabular-nums">{formatUsd(row.value)}</span>
                      </div>
                      <div className="mt-1 flex items-center gap-2">
                        <div className="h-2 flex-1 overflow-hidden rounded-full bg-muted">
                          <div
                            className={cn(
                              "h-full rounded-full",
                              row.key === "current"
                                ? "bg-sky-400"
                                : row.key === "d1_30"
                                  ? "bg-cyan-400"
                                  : row.key === "d31_60"
                                    ? "bg-amber-400"
                                    : "bg-red-400",
                            )}
                            style={{ width: `${Math.min(pct, 100)}%` }}
                          />
                        </div>
                        <span className="w-12 text-right text-xs tabular-nums text-muted-foreground">
                          {pct.toFixed(1)}%
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </Panel>

            <Panel title="Acuerdos de pago" subtitle="Estado de las PTP">
              <div className="space-y-2">
                {COLLECTION_PROMISE_STATUSES.map((status) => {
                  const row = promiseStats.find((item) => item.status === status.value);
                  const count = Number(row?.count ?? 0);
                  const amount = Number(row?.amount ?? 0);
                  return (
                    <div
                      key={status.value}
                      className="flex items-center justify-between rounded-lg border border-border px-3 py-2"
                    >
                      <div>
                        <p className="text-sm font-medium text-foreground">{status.label}</p>
                        <p className="text-xs text-muted-foreground">{count} acuerdos</p>
                      </div>
                      <p className="text-sm font-semibold tabular-nums">{formatUsd(amount)}</p>
                    </div>
                  );
                })}
              </div>
              <p className="mt-3 text-xs text-muted-foreground">
                Pendientes: {summary.pending} · Comisión estimada del mes:{" "}
                {formatUsd(summary.commission)}
              </p>
            </Panel>
          </div>

          <Panel title="Recuperación diaria" subtitle="Pagos de los últimos 30 días">
            {recovery.length === 0 ? (
              <EmptyState icon={Wallet} title="Sin pagos en los últimos 30 días" />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Fecha</TableHead>
                    <TableHead className="text-right">Pagos</TableHead>
                    <TableHead className="text-right">Recuperado</TableHead>
                    <TableHead className="text-right">Promedio</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {recovery.map((row) => (
                    <TableRow key={row.paid_at}>
                      <TableCell>{formatDate(row.paid_at)}</TableCell>
                      <TableCell className="text-right tabular-nums">{row.payments}</TableCell>
                      <TableCell className="text-right tabular-nums text-emerald-300">
                        {formatUsd(row.recovered)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums text-muted-foreground">
                        {formatUsd(Number(row.recovered) / Math.max(Number(row.payments), 1))}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </Panel>

          <DebtorConversations />

          <Panel
            title="Contactabilidad por hora"
            subtitle="Llamadas de los últimos 30 días, hora de Venezuela"
          >
            <ContactabilityPanel rows={contactability} />
          </Panel>

          <div className="grid gap-4 lg:grid-cols-2">
            <Panel title="Productividad por gestor" subtitle="Gestiones de los últimos 30 días">
              {agents.length === 0 ? (
                <EmptyState icon={BarChart3} title="Sin gestiones registradas" />
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Gestor</TableHead>
                      <TableHead className="text-right">Gestiones</TableHead>
                      <TableHead className="text-right">Contacto</TableHead>
                      <TableHead className="text-right">PTP</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {agents.map((row) => (
                      <TableRow key={row.user_id}>
                        <TableCell className="font-medium">
                          {members[row.user_id] ?? "Usuario"}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{row.actions}</TableCell>
                        <TableCell className="text-right tabular-nums">
                          {row.actions > 0
                            ? formatPercent((row.contacted / row.actions) * 100)
                            : "—"}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {row.promises_created}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </Panel>

            <Panel title="Comisiones del mes" subtitle="Cálculo según reglas por tramo">
              {commissions.length === 0 ? (
                <EmptyState
                  icon={Handshake}
                  title="Sin comisiones calculadas"
                  hint="Configura el porcentaje por tramo en Políticas."
                />
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Gestor</TableHead>
                      <TableHead>Mes</TableHead>
                      <TableHead className="text-right">Recuperado</TableHead>
                      <TableHead className="text-right">Comisión</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {commissions.map((row, index) => (
                      <TableRow key={`${row.user_id ?? "none"}-${row.month}-${index}`}>
                        <TableCell className="font-medium">
                          {row.user_id ? (members[row.user_id] ?? "Usuario") : "Sin asignar"}
                        </TableCell>
                        <TableCell>{row.month}</TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatUsd(row.recovered)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums text-emerald-300">
                          {formatUsd(row.commission)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </Panel>
          </div>
        </>
      )}
    </div>
  );
}
