'use client';

// ============================================================
// Centro ATC — portada del módulo ATC y Soporte.
//
// Reúne lo que un supervisor necesita ver al abrir el turno:
//   * carga real de la bandeja por estado (migración 150);
//   * colas y escalamientos pendientes (migración 151);
//   * tickets abiertos de la mesa de ayuda (migración 149).
//
// No inventa métricas: todo sale de `conversations`, `atc_queues`,
// `atc_escalations` y `support_tickets`. Si la 151 todavía no está
// aplicada, la página sigue mostrando la bandeja y avisa qué falta.
// ============================================================

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { formatDistanceToNow, startOfDay } from 'date-fns';
import { es } from 'date-fns/locale';
import {
  AlertTriangle,
  ArrowRight,
  BarChart3,
  BookOpen,
  CalendarClock,
  Gauge,
  LifeBuoy,
  Layers,
  Inbox,
  Loader2,
  RefreshCw,
  Ticket,
} from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { useAuth } from '@/hooks/use-auth';
import { createClient } from '@/lib/supabase/client';
import {
  atcQueueKindLabel,
  type AtcEscalation,
  type AtcQueue,
} from '@/lib/atc/queues';

interface EscalationWithQueue extends AtcEscalation {
  queue?: { name: string; color: string } | null;
  conversation?: {
    id: string;
    channel: string | null;
    contact?: { name: string | null; phone: string | null } | null;
  } | null;
}

interface Counts {
  open: number;
  pending: number;
  escalated: number;
  snoozed: number;
  resolvedToday: number;
  ticketsOpen: number;
}

const EMPTY_COUNTS: Counts = {
  open: 0,
  pending: 0,
  escalated: 0,
  snoozed: 0,
  resolvedToday: 0,
  ticketsOpen: 0,
};

export default function AtcCenterPage() {
  const supabase = createClient();
  const router = useRouter();
  const { accountId, accountRole } = useAuth();

  const [counts, setCounts] = useState<Counts>(EMPTY_COUNTS);
  const [queues, setQueues] = useState<AtcQueue[]>([]);
  const [escalations, setEscalations] = useState<EscalationWithQueue[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [missingMigration, setMissingMigration] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (isRefresh = false) => {
      if (!accountId) return;
      if (isRefresh) setRefreshing(true);

      const today = startOfDay(new Date()).toISOString();

      const [
        openRes,
        pendingRes,
        escalatedRes,
        snoozedRes,
        resolvedRes,
        ticketsRes,
      ] = await Promise.all([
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
        supabase
          .from('conversations')
          .select('id', { count: 'exact', head: true })
          .eq('account_id', accountId)
          .eq('status', 'closed')
          .gte('closed_at', today),
        supabase
          .from('support_tickets')
          .select('id', { count: 'exact', head: true })
          .eq('account_id', accountId)
          .in('status', ['open', 'in_progress', 'waiting']),
      ]);

      setCounts({
        open: openRes.count ?? 0,
        pending: pendingRes.count ?? 0,
        escalated: escalatedRes.count ?? 0,
        snoozed: snoozedRes.count ?? 0,
        resolvedToday: resolvedRes.count ?? 0,
        ticketsOpen: ticketsRes.count ?? 0,
      });

      const queuesRes = await supabase
        .from('atc_queues')
        .select('*')
        .eq('account_id', accountId)
        .order('sort_order', { ascending: true });

      if (queuesRes.error) {
        // 42P01 = la tabla no existe: falta la migración 151.
        setMissingMigration(queuesRes.error.code === '42P01');
        if (queuesRes.error.code !== '42P01') {
          console.error('Failed to load ATC queues:', queuesRes.error);
          setError('No se pudieron cargar las colas.');
        }
        setQueues([]);
        setEscalations([]);
        setLoading(false);
        setRefreshing(false);
        return;
      }

      setMissingMigration(false);
      setError(null);
      setQueues((queuesRes.data ?? []) as AtcQueue[]);

      const escalationsRes = await supabase
        .from('atc_escalations')
        .select(
          '*, queue:atc_queues!atc_escalations_to_queue_fkey(name, color)'
        )
        .eq('account_id', accountId)
        .eq('status', 'pending')
        .order('created_at', { ascending: true });

      if (escalationsRes.error) {
        console.error('Failed to load ATC escalations:', escalationsRes.error);
        setError('No se pudieron cargar los escalamientos.');
        setEscalations([]);
        setLoading(false);
        setRefreshing(false);
        return;
      }

      const rows = (escalationsRes.data ?? []) as EscalationWithQueue[];
      const conversationIds = rows
        .map((row) => row.conversation_id)
        .filter((id): id is string => Boolean(id));

      if (conversationIds.length > 0) {
        const conversationsRes = await supabase
          .from('conversations')
          .select('id, channel, contact:contacts(name, phone)')
          .in('id', conversationIds);

        if (!conversationsRes.error) {
          const byId = new Map<
            string,
            NonNullable<EscalationWithQueue['conversation']>
          >(
            (conversationsRes.data ?? []).map((conversation) => [
              conversation.id,
              conversation as unknown as NonNullable<
                EscalationWithQueue['conversation']
              >,
            ])
          );
          for (const row of rows) {
            if (!row.conversation_id) continue;
            row.conversation = byId.get(row.conversation_id) ?? null;
          }
        }
      }

      setEscalations(rows);
      setLoading(false);
      setRefreshing(false);
    },
    [accountId, supabase]
  );

  useEffect(() => {
    // Se difiere un tick para no encadenar renders durante el montaje;
    // la carga real es asíncrona y actualiza estado al resolver.
    const timer = setTimeout(() => void load(), 0);
    return () => clearTimeout(timer);
  }, [load]);

  const pendingByQueue = useMemo(() => {
    const map = new Map<string, EscalationWithQueue[]>();
    for (const escalation of escalations) {
      const list = map.get(escalation.to_queue_id) ?? [];
      list.push(escalation);
      map.set(escalation.to_queue_id, list);
    }
    return map;
  }, [escalations]);

  const activeQueues = queues.filter((queue) => queue.active);
  const oldest = escalations[0] ?? null;

  if (loading) {
    return (
      <div className="text-muted-foreground flex items-center justify-center py-24">
        <Loader2 className="mr-2 h-5 w-5 animate-spin" />
        Cargando el centro ATC…
      </div>
    );
  }

  return (
    <div className="space-y-6 p-4 md:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Centro ATC</h1>
          <p className="text-muted-foreground text-sm">
            Bandeja, colas y escalamientos de atención al cliente en un solo
            lugar.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => router.push('/inbox')}
          >
            <Inbox className="mr-2 h-4 w-4" />
            Abrir bandeja
          </Button>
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

      {missingMigration && (
        <div className="flex items-start gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
          <div>
            <p className="font-medium text-amber-700 dark:text-amber-300">
              Falta la migración 151 (colas y escalamientos)
            </p>
            <p className="text-muted-foreground">
              La bandeja y los tickets ya funcionan. Ejecute
              <code className="bg-muted mx-1 rounded px-1 py-0.5 text-xs">
                PROD_UPDATE_151_atc_queues.sql
              </code>
              en Supabase para activar las colas, los formularios y el
              escalamiento.
            </p>
          </div>
        </div>
      )}

      {error && (
        <div className="border-destructive/40 bg-destructive/10 text-destructive rounded-lg border px-4 py-3 text-sm">
          {error}
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Kpi label="Abiertas" value={counts.open} tone="text-primary" />
        <Kpi label="En espera" value={counts.pending} tone="text-amber-600" />
        <Kpi
          label="Escaladas"
          value={counts.escalated}
          tone="text-violet-600"
        />
        <Kpi label="Pospuestas" value={counts.snoozed} tone="text-sky-600" />
        <Kpi label="Resueltas hoy" value={counts.resolvedToday} />
        <Kpi label="Tickets abiertos" value={counts.ticketsOpen} />
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
        <Card className="border-border">
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
            <CardTitle className="flex items-center gap-2 text-base">
              <Layers className="text-muted-foreground h-4 w-4" />
              Colas de atención
            </CardTitle>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => router.push('/atc/colas')}
            >
              Gestionar
              <ArrowRight className="ml-2 h-3.5 w-3.5" />
            </Button>
          </CardHeader>
          <CardContent className="space-y-2">
            {activeQueues.length === 0 ? (
              <p className="text-muted-foreground py-6 text-center text-sm">
                {missingMigration
                  ? 'Las colas se crean al aplicar la migración 151.'
                  : 'No hay colas activas. Actívelas en Colas y escalamientos.'}
              </p>
            ) : (
              activeQueues.map((queue) => {
                const pending = pendingByQueue.get(queue.id) ?? [];
                return (
                  <div
                    key={queue.id}
                    className="border-border/70 flex items-center gap-3 rounded-lg border px-3 py-2.5"
                  >
                    <span
                      className="h-8 w-1 rounded-full"
                      style={{ backgroundColor: queue.color }}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="truncate text-sm font-medium">
                          {queue.name}
                        </p>
                        <Badge variant="outline" className="text-[10px]">
                          {atcQueueKindLabel(queue.kind)}
                        </Badge>
                      </div>
                      <p className="text-muted-foreground truncate text-xs">
                        {queue.description || 'Sin descripción'}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="text-sm font-semibold tabular-nums">
                        {pending.length}
                      </p>
                      <p className="text-muted-foreground text-[10px] tracking-wide uppercase">
                        pendientes
                      </p>
                    </div>
                  </div>
                );
              })
            )}
          </CardContent>
        </Card>

        <Card className="border-border">
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
            <CardTitle className="flex items-center gap-2 text-base">
              <AlertTriangle className="text-muted-foreground h-4 w-4" />
              Escalamientos pendientes
            </CardTitle>
            <Badge variant={escalations.length > 0 ? 'default' : 'outline'}>
              {escalations.length}
            </Badge>
          </CardHeader>
          <CardContent className="space-y-2">
            {escalations.length === 0 ? (
              <p className="text-muted-foreground py-6 text-center text-sm">
                Nada pendiente. Los casos escalados aparecen aquí hasta que otra
                cola los acepte.
              </p>
            ) : (
              escalations.slice(0, 6).map((escalation) => (
                <Link
                  key={escalation.id}
                  href="/atc/colas"
                  className="border-border/70 hover:bg-muted/50 block rounded-lg border px-3 py-2 transition-colors"
                >
                  <div className="flex items-center justify-between gap-2">
                    <p className="truncate text-sm font-medium">
                      {escalation.conversation?.contact?.name ||
                        escalation.conversation?.contact?.phone ||
                        'Conversación'}
                    </p>
                    <span className="text-muted-foreground shrink-0 text-[10px]">
                      {formatDistanceToNow(new Date(escalation.created_at), {
                        addSuffix: true,
                        locale: es,
                      })}
                    </span>
                  </div>
                  <p className="text-muted-foreground truncate text-xs">
                    → {escalation.queue?.name ?? 'Cola'} ·{' '}
                    {escalation.conversation?.channel ?? 'sin canal'}
                  </p>
                </Link>
              ))
            )}
            {oldest && (
              <p className="text-muted-foreground pt-1 text-[11px]">
                Más antiguo:{' '}
                {formatDistanceToNow(new Date(oldest.created_at), {
                  addSuffix: true,
                  locale: es,
                })}
              </p>
            )}
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        <QuickLink
          href="/inbox"
          icon={Inbox}
          title="Bandeja omnicanal"
          description="WhatsApp y webchat con estados, ficha 360 y escalamiento."
        />
        <QuickLink
          href="/atc/colas"
          icon={Layers}
          title="Colas y escalamientos"
          description="N1, pagos, N2 y QA: aceptar, devolver y medir rebotes."
        />
        <QuickLink
          href="/atc/metricas"
          icon={BarChart3}
          title="Métricas ATC"
          description="Primera respuesta, resolución, reaperturas y rebotes."
        />
        <QuickLink
          href="/atc/conocimiento"
          icon={BookOpen}
          title="Conocimiento"
          description="Respuestas validadas con versión, aprobación e historial."
        />
        {accountRole === 'admin' || accountRole === 'owner' || accountRole === 'supervisor' ? (
          <>
            <QuickLink
              href="/atc/supervision"
              icon={Gauge}
              title="Supervisión en vivo"
              description="Tiempo muerto, pausas, conexión y alertas por agente."
            />
            <QuickLink
              href="/atc/wfm"
              icon={CalendarClock}
              title="WFM y cobertura"
              description="Turnos, conexión, disponibilidad y adherencia del chat."
            />
          </>
        ) : null}
        <QuickLink
          href="/soporte"
          icon={Ticket}
          title="Tickets de soporte"
          description="Casos manuales con cédula, prioridad, notas internas e hilo."
        />
      </div>

      <p className="text-muted-foreground flex items-center gap-2 text-xs">
        <LifeBuoy className="h-3.5 w-3.5" />
        Módulo ATC y Soporte · datos en vivo de este negocio.
      </p>
    </div>
  );
}

function Kpi({
  label,
  value,
  tone,
}: {
  label: string;
  value: number;
  tone?: string;
}) {
  return (
    <Card className="border-border">
      <CardContent className="p-3">
        <p className="text-muted-foreground text-[11px] tracking-wide uppercase">
          {label}
        </p>
        <p className={`text-2xl font-semibold tabular-nums ${tone ?? ''}`}>
          {value}
        </p>
      </CardContent>
    </Card>
  );
}

function QuickLink({
  href,
  icon: Icon,
  title,
  description,
}: {
  href: string;
  icon: typeof Inbox;
  title: string;
  description: string;
}) {
  return (
    <Link
      href={href}
      className="group border-border bg-card hover:border-primary/40 hover:bg-muted/40 rounded-lg border px-4 py-3 transition-colors"
    >
      <div className="flex items-center gap-2 text-sm font-medium">
        <Icon className="text-muted-foreground group-hover:text-primary h-4 w-4" />
        {title}
        <ArrowRight className="text-muted-foreground ml-auto h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
      </div>
      <p className="text-muted-foreground mt-1 text-xs">{description}</p>
    </Link>
  );
}
