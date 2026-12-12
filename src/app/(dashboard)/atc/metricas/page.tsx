'use client';

// ============================================================
// Métricas ATC — rendimiento real de la bandeja y las colas.
//
// Todo se calcula con las marcas de tiempo de la 150 y los
// escalamientos de la 151. Si un indicador no tiene muestra, se
// muestra "—" y se explica por qué; nunca se rellena con ceros ni
// con datos estimados.
// ============================================================

import { useCallback, useEffect, useMemo, useState } from 'react';
import { endOfDay, format, startOfDay, subDays } from 'date-fns';
import { es } from 'date-fns/locale';
import {
  AlertTriangle,
  BarChart3,
  Clock,
  Loader2,
  RefreshCw,
  RotateCcw,
  Users,
} from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Panel } from '@/components/metrics/panel';
import { BarChart } from '@/components/tremor/bar-chart';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useAuth } from '@/hooks/use-auth';
import { createClient } from '@/lib/supabase/client';
import {
  atcChannelLabel,
  computeAtcMetrics,
  formatAtcHours,
  formatAtcMinutes,
  formatAtcPercent,
  type AtcBacklog,
  type AtcConversationMetricRow,
  type AtcEscalationMetricRow,
} from '@/lib/atc/metrics';

type PeriodDays = 7 | 30 | 90;

const PERIODS: { value: string; label: string; days: PeriodDays }[] = [
  { value: '7', label: 'Últimos 7 días', days: 7 },
  { value: '30', label: 'Últimos 30 días', days: 30 },
  { value: '90', label: 'Últimos 90 días', days: 90 },
];

interface AgentRow {
  user_id: string;
  full_name: string | null;
}

interface QueueRow {
  id: string;
  name: string;
  color: string;
}

const EMPTY_BACKLOG: AtcBacklog = {
  openNow: 0,
  pendingNow: 0,
  escalatedNow: 0,
  snoozedNow: 0,
};

export default function AtcMetricsPage() {
  const supabase = createClient();
  const { accountId } = useAuth();

  const [days, setDays] = useState<PeriodDays>(30);
  const [conversations, setConversations] = useState<
    AtcConversationMetricRow[]
  >([]);
  const [escalations, setEscalations] = useState<AtcEscalationMetricRow[]>([]);
  const [agents, setAgents] = useState<AgentRow[]>([]);
  const [queues, setQueues] = useState<QueueRow[]>([]);
  const [backlog, setBacklog] = useState<AtcBacklog>(EMPTY_BACKLOG);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const from = useMemo(() => startOfDay(subDays(new Date(), days - 1)), [days]);
  const to = useMemo(() => endOfDay(new Date()), []);

  const load = useCallback(
    async (isRefresh = false) => {
      if (!accountId) return;
      if (isRefresh) setRefreshing(true);

      const fromIso = from.toISOString();

      const [conversationsRes, escalationsRes, agentsRes, queuesRes] =
        await Promise.all([
          supabase
            .from('conversations')
            .select(
              'id, channel, status, created_at, first_human_reply_at, closed_at, last_closed_at, reopen_count, assigned_agent_id, issue_code, close_reason'
            )
            .eq('account_id', accountId)
            .or(`created_at.gte.${fromIso},closed_at.gte.${fromIso}`)
            .order('created_at', { ascending: false })
            .limit(5000),
          supabase
            .from('atc_escalations')
            .select(
              'id, status, conversation_id, to_queue_id, created_at, accepted_at, returned_at'
            )
            .eq('account_id', accountId)
            .gte('created_at', fromIso)
            .limit(5000),
          supabase
            .from('profiles')
            .select('user_id, full_name')
            .eq('account_id', accountId),
          supabase
            .from('atc_queues')
            .select('id, name, color')
            .eq('account_id', accountId),
        ]);

      const [openRes, pendingRes, escalatedRes, snoozedRes] = await Promise.all(
        [
          supabase
            .from('conversations')
            .select('id', { count: 'exact', head: true })
            .eq('account_id', accountId)
            .eq('status', 'open'),
          supabase
            .from('conversations')
            .select('id', { count: 'exact', head: true })
            .eq('account_id', accountId)
            .eq('status', 'pending'),
          supabase
            .from('conversations')
            .select('id', { count: 'exact', head: true })
            .eq('account_id', accountId)
            .eq('status', 'escalated'),
          supabase
            .from('conversations')
            .select('id', { count: 'exact', head: true })
            .eq('account_id', accountId)
            .eq('status', 'snoozed'),
        ]
      );

      setBacklog({
        openNow: openRes.count ?? 0,
        pendingNow: pendingRes.count ?? 0,
        escalatedNow: escalatedRes.count ?? 0,
        snoozedNow: snoozedRes.count ?? 0,
      });

      if (conversationsRes.error) {
        console.error('Failed to load ATC metrics:', conversationsRes.error);
        setError('No se pudieron cargar las conversaciones.');
        setConversations([]);
      } else {
        setError(null);
        setConversations(
          (conversationsRes.data ?? []) as AtcConversationMetricRow[]
        );
      }

      if (escalationsRes.error) {
        console.error('Failed to load ATC escalations:', escalationsRes.error);
        setEscalations([]);
      } else {
        setEscalations((escalationsRes.data ?? []) as AtcEscalationMetricRow[]);
      }

      setAgents((agentsRes.data ?? []) as AgentRow[]);
      setQueues((queuesRes.data ?? []) as QueueRow[]);
      setLoading(false);
      setRefreshing(false);
    },
    [accountId, from, supabase]
  );

  useEffect(() => {
    // Diferido un tick para no encadenar renders en el montaje.
    const timer = setTimeout(() => void load(), 0);
    return () => clearTimeout(timer);
  }, [load]);

  const metrics = useMemo(
    () =>
      computeAtcMetrics({
        conversations,
        escalations,
        from,
        to,
        backlog,
      }),
    [conversations, escalations, from, to, backlog]
  );

  const agentNames = useMemo(
    () => new Map(agents.map((agent) => [agent.user_id, agent.full_name])),
    [agents]
  );
  const queueNames = useMemo(
    () => new Map(queues.map((queue) => [queue.id, queue])),
    [queues]
  );

  if (loading) {
    return (
      <div className="text-muted-foreground flex items-center justify-center py-24">
        <Loader2 className="mr-2 h-5 w-5 animate-spin" />
        Calculando métricas ATC…
      </div>
    );
  }

  return (
    <div className="space-y-6 p-4 md:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Métricas ATC</h1>
          <p className="text-muted-foreground text-sm">
            Del {format(from, 'd MMM', { locale: es })} al{' '}
            {format(to, 'd MMM yyyy', { locale: es })}. Calculadas con la
            bitácora de la conversación y los escalamientos.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Select
            value={String(days)}
            onValueChange={(value) => {
              const next = (PERIODS.find((period) => period.value === value)
                ?.days ?? 30) as PeriodDays;
              setDays(next);
              setLoading(true);
            }}
          >
            <SelectTrigger className="bg-background h-8 w-44 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {PERIODS.map((period) => (
                <SelectItem key={period.value} value={period.value}>
                  {period.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Button
            variant="outline"
            size="sm"
            onClick={() => void load(true)}
            disabled={refreshing}
          >
            {refreshing ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : (
              <RefreshCw className="mr-2 h-4 w-4" />
            )}
            Actualizar
          </Button>
        </div>
      </div>

      {error && (
        <div className="border-destructive/40 bg-destructive/10 text-destructive rounded-lg border px-4 py-3 text-sm">
          {error}
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-6">
        <Kpi
          label="Conversaciones creadas"
          value={metrics.totals.created.toLocaleString('es-ES')}
        />
        <Kpi
          label="Resueltas en el período"
          value={metrics.totals.resolved.toLocaleString('es-ES')}
        />
        <Kpi
          label="Primera respuesta"
          value={formatAtcMinutes(metrics.frtMinutes)}
          hint={`${metrics.frtSample} con respuesta humana`}
        />
        <Kpi
          label="Tiempo de resolución"
          value={formatAtcHours(metrics.resolutionHours)}
          hint={`${metrics.resolutionSample} cerradas con fecha`}
        />
        <Kpi
          label="Reaperturas"
          value={formatAtcPercent(metrics.reopenRate)}
          hint={`${metrics.reopenSample} con cierre registrado`}
        />
        <Kpi
          label="Rebotes de cola"
          value={formatAtcPercent(metrics.bounceRate)}
          hint={`${metrics.bounceSample} escalamientos decididos`}
        />
      </div>

      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="text-muted-foreground">Ahora mismo:</span>
        <StatusChip label="Abiertas" value={metrics.totals.openNow} />
        <StatusChip label="En espera" value={metrics.totals.pendingNow} />
        <StatusChip label="Escaladas" value={metrics.totals.escalatedNow} />
        <StatusChip label="Pospuestas" value={metrics.totals.snoozedNow} />
      </div>

      <Panel
        title="Volumen por día"
        subtitle="Conversaciones creadas y resueltas"
        actions={
          <span className="text-muted-foreground flex items-center gap-3 text-[11px]">
            <span className="flex items-center gap-1">
              <span className="size-2 rounded-full bg-blue-500" />
              Creadas
            </span>
            <span className="flex items-center gap-1">
              <span className="size-2 rounded-full bg-emerald-500" />
              Resueltas
            </span>
          </span>
        }
      >
        {metrics.totals.created === 0 && metrics.totals.resolved === 0 ? (
          <EmptyState text="No hay actividad en el período elegido." />
        ) : (
          <BarChart
            data={metrics.daily}
            index="day"
            categories={['Creadas', 'Resueltas']}
            colors={['blue', 'emerald']}
            valueFormatter={(value) => value.toLocaleString('es-ES')}
            yAxisWidth={40}
            allowDecimals={false}
            className="h-[260px]"
          />
        )}
      </Panel>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
        <Panel
          title="Rendimiento por agente"
          subtitle="Asignación actual del hilo y primera respuesta humana"
        >
          {metrics.byAgent.length === 0 ? (
            <EmptyState text="Sin conversaciones asignadas en el período." />
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Agente</TableHead>
                    <TableHead className="text-right">Hilos</TableHead>
                    <TableHead className="text-right">Resueltos</TableHead>
                    <TableHead className="text-right">Abiertos</TableHead>
                    <TableHead className="text-right">1.ª respuesta</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {metrics.byAgent.slice(0, 12).map((row) => (
                    <TableRow key={row.agentId ?? 'unassigned'}>
                      <TableCell className="font-medium">
                        {row.agentId
                          ? (agentNames.get(row.agentId) ??
                            'Agente sin perfil visible')
                          : 'Sin asignar'}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {row.total}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {row.resolved}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {row.open}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {formatAtcMinutes(row.frtMinutes)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </Panel>

        <Panel title="Por canal" subtitle="Hilos creados en el período">
          {metrics.byChannel.length === 0 ? (
            <EmptyState text="Sin conversaciones nuevas." />
          ) : (
            <div className="space-y-2">
              {metrics.byChannel.map((row) => {
                const pct =
                  metrics.totals.created > 0
                    ? (row.total / metrics.totals.created) * 100
                    : 0;
                return (
                  <div key={row.channel} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium">
                        {atcChannelLabel(row.channel)}
                      </span>
                      <span className="text-muted-foreground tabular-nums">
                        {row.total} · {pct.toFixed(0)} %
                      </span>
                    </div>
                    <div className="bg-muted h-1.5 overflow-hidden rounded-full">
                      <div
                        className="bg-primary h-full rounded-full"
                        style={{ width: `${Math.max(pct, 2)}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Panel>
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <Panel
          title="Colas y escalamientos"
          subtitle="Espera medida desde el escalamiento hasta la aceptación"
        >
          {metrics.byQueue.length === 0 ? (
            <EmptyState text="Sin escalamientos en el período." />
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Cola</TableHead>
                    <TableHead className="text-right">Casos</TableHead>
                    <TableHead className="text-right">Pendientes</TableHead>
                    <TableHead className="text-right">Devueltos</TableHead>
                    <TableHead className="text-right">Espera media</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {metrics.byQueue.map((row) => {
                    const queue = queueNames.get(row.queueId);
                    return (
                      <TableRow key={row.queueId}>
                        <TableCell>
                          <span className="flex items-center gap-2 font-medium">
                            <span
                              className="size-2 rounded-full"
                              style={{
                                backgroundColor: queue?.color ?? '#94a3b8',
                              }}
                            />
                            {queue?.name ?? 'Cola'}
                          </span>
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {row.total}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {row.pending}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {row.returned}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatAtcMinutes(row.waitMinutes)}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </Panel>

        <Panel
          title="Motivos más frecuentes"
          subtitle="Tipificación de los casos resueltos en el período"
        >
          {metrics.byIssue.length === 0 ? (
            <EmptyState text="Los cierres aún no tienen motivo registrado." />
          ) : (
            <div className="space-y-2">
              {metrics.byIssue.map((row) => {
                const max = metrics.byIssue[0]?.total ?? 1;
                const width = max > 0 ? (row.total / max) * 100 : 0;
                return (
                  <div key={row.issue} className="space-y-1">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="truncate font-medium">{row.issue}</span>
                      <span className="text-muted-foreground shrink-0 tabular-nums">
                        {row.total}
                      </span>
                    </div>
                    <div className="bg-muted h-1.5 overflow-hidden rounded-full">
                      <div
                        className="h-full rounded-full bg-amber-500"
                        style={{ width: `${Math.max(width, 2)}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Panel>
      </div>

      <div className="grid gap-3 md:grid-cols-3">
        <InfoCard
          icon={Clock}
          title="Cómo se mide"
          text="Primera respuesta humana: solo mensajes enviados por un agente, no por el bot. Resolución: creación → cierre; las reaperturas conservan su último cierre."
        />
        <InfoCard
          icon={RotateCcw}
          title="Rebotes"
          text="Se calculan sobre escalamientos ya decididos (aceptados o devueltos). Los pendientes no cuentan como rebote."
        />
        <InfoCard
          icon={Users}
          title="Muestra"
          text="Cada tarjeta indica cuántos casos respaldan el promedio. Si la muestra es cero, se muestra “—” en vez de un valor falso."
        />
      </div>

      {metrics.totals.created === 0 && (
        <div className="border-border bg-muted/30 text-muted-foreground flex items-start gap-2 rounded-lg border px-4 py-3 text-xs">
          <BarChart3 className="mt-0.5 h-4 w-4 shrink-0" />
          Aún no hay conversaciones en este período. Cuando la bandeja empiece a
          recibir mensajes, las métricas se llenan solas.
        </div>
      )}

      <p className="text-muted-foreground flex items-center gap-2 text-[11px]">
        <AlertTriangle className="h-3.5 w-3.5" />
        Se muestran hasta 5.000 conversaciones y 5.000 escalamientos del
        período. Si el volumen crece, se moverá el cálculo a una vista SQL.
      </p>
    </div>
  );
}

function Kpi({
  label,
  value,
  hint,
}: {
  label: string;
  value: string;
  hint?: string;
}) {
  return (
    <div className="border-border bg-card rounded-xl border p-3">
      <p className="text-muted-foreground text-[11px] tracking-wide uppercase">
        {label}
      </p>
      <p className="mt-0.5 text-2xl font-semibold tabular-nums">{value}</p>
      {hint && (
        <p className="text-muted-foreground mt-0.5 truncate text-[10px]">
          {hint}
        </p>
      )}
    </div>
  );
}

function StatusChip({ label, value }: { label: string; value: number }) {
  return (
    <Badge variant="outline" className="gap-1 text-[11px]">
      {label}
      <span className="font-semibold tabular-nums">{value}</span>
    </Badge>
  );
}

function EmptyState({ text }: { text: string }) {
  return (
    <p className="text-muted-foreground py-10 text-center text-sm">{text}</p>
  );
}

function InfoCard({
  icon: Icon,
  title,
  text,
}: {
  icon: typeof Clock;
  title: string;
  text: string;
}) {
  return (
    <div className="border-border bg-card rounded-lg border px-4 py-3">
      <p className="flex items-center gap-2 text-sm font-medium">
        <Icon className="text-muted-foreground h-4 w-4" />
        {title}
      </p>
      <p className="text-muted-foreground mt-1 text-xs">{text}</p>
    </div>
  );
}
