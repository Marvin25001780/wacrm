'use client';

// ============================================================
// WFM de ATC — cobertura del chat en vivo (120/121).
//
// No crea tablas: usa los turnos (`agent_shifts`) y la bitácora de
// estados (`agent_status_log`) que ya administra Telefonía. Esta
// pantalla responde lo que un supervisor de ATC necesita:
//
//   * quién está en turno ahora,
//   * quién está conectado, disponible o en pausa,
//   * quién está conectado fuera de turno (riesgo de adherencia),
//   * quién está en turno pero desconectado (hueco de cobertura),
//   * cuántos chats abiertos tiene cada agente,
//   * adherencia del día o de la semana.
//
// La planificación de turnos se hace en Telefonía → Adherencia para
// no duplicar el CRUD ni el calendario.
// ============================================================

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  CalendarClock,
  ExternalLink,
  Loader2,
  RefreshCw,
  Users,
} from 'lucide-react';

import { Panel } from '@/components/metrics/panel';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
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
import { derivePresence } from '@/lib/presence';
import {
  activeShiftsAt,
  caracasDayTime,
  caracasTime,
  coverageState,
  nextShiftStartMs,
  wfmWindow,
  type WfmShift,
} from '@/lib/atc/wfm';
import {
  computeAdherenceReport,
  formatRatio,
  type AdherenceRow,
  type StatusEventRow,
} from '@/lib/telephony/adherence';
import {
  loadMemberPresence,
  loadTelephonyRoster,
  type TelephonyPresenceRow,
  type TelephonyRosterMember,
} from '@/lib/telephony/roster';
import { agentStatusLabel, type AgentStatus } from '@/types';

interface ShiftRow extends WfmShift {
  id: string;
  break_start?: string | null;
  break_end?: string | null;
}

type PresenceRow = TelephonyPresenceRow;

const STATUS_VALUES: AgentStatus[] = ['available', 'busy', 'wrap_up', 'break'];

function isAgentStatus(value: string): value is AgentStatus {
  return (STATUS_VALUES as string[]).includes(value);
}

interface LiveRow {
  member: TelephonyRosterMember;
  connected: boolean;
  away: boolean;
  agentStatus: AgentStatus;
  onShift: boolean;
  shiftStart: number | null;
  shiftEnd: number | null;
  nextStart: number | null;
  openChats: number;
  adherence: AdherenceRow | null;
}

function duration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '—';
  const total = Math.round(seconds / 60);
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  if (hours && minutes) return `${hours} h ${minutes} min`;
  if (hours) return `${hours} h`;
  return `${minutes} min`;
}

function coverageBadge(row: LiveRow) {
  const state = coverageState({
    onShift: row.onShift,
    connected: row.connected,
    agentStatus: row.agentStatus,
  });

  if (state === 'offline') {
    return (
      <Badge variant="outline" className="border-border text-muted-foreground">
        Desconectado
      </Badge>
    );
  }
  if (state === 'break') {
    return (
      <Badge
        variant="outline"
        className="border-amber-500/40 text-amber-600 dark:text-amber-400"
      >
        Pausa
      </Badge>
    );
  }
  if (state === 'off_shift_connected') {
    return (
      <Badge
        variant="outline"
        className="border-sky-500/40 text-sky-600 dark:text-sky-400"
      >
        Fuera de turno
      </Badge>
    );
  }
  if (row.away) {
    return (
      <Badge variant="outline" className="border-border text-muted-foreground">
        Inactivo
      </Badge>
    );
  }
  return (
    <Badge
      variant="outline"
      className="border-emerald-500/40 text-emerald-600 dark:text-emerald-400"
    >
      {agentStatusLabel(row.agentStatus)}
    </Badge>
  );
}

function adherenceTone(value: number | null): string {
  if (value == null) return 'text-muted-foreground';
  if (value >= 0.9) return 'text-emerald-600 dark:text-emerald-400';
  if (value >= 0.75) return 'text-amber-600 dark:text-amber-400';
  return 'text-red-600 dark:text-red-400';
}

const ROLE_LABEL: Record<string, string> = {
  owner: 'Dueño',
  admin: 'Admin',
  agent: 'Agente',
};

export default function AtcWfmPage() {
  const supabase = createClient();
  const { accountId, accountRole, loading: authLoading } = useAuth();
  const canView = accountRole === 'admin' || accountRole === 'owner' || accountRole === 'supervisor';

  const [roster, setRoster] = useState<TelephonyRosterMember[]>([]);
  const [presence, setPresence] = useState<PresenceRow[]>([]);
  const [shifts, setShifts] = useState<ShiftRow[]>([]);
  const [events, setEvents] = useState<StatusEventRow[]>([]);
  const [openChats, setOpenChats] = useState<Record<string, number>>({});
  const [periodDays, setPeriodDays] = useState<1 | 7 | 30>(1);
  const [now, setNow] = useState(() => Date.now());
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [missingMigration, setMissingMigration] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (isRefresh = false) => {
      if (!accountId) return;
      if (isRefresh) setRefreshing(true);

      const at = Date.now();
      const window = wfmWindow(periodDays, at);

      const [rosterData, presenceData, shiftsRes, eventsRes, chatsRes] =
        await Promise.all([
          loadTelephonyRoster(supabase, accountId),
          loadMemberPresence(supabase, accountId).catch(() => []),
          supabase
            .from('agent_shifts')
            .select(
              'id, user_id, weekday, start_time, end_time, break_start, break_end'
            )
            .eq('account_id', accountId),
          supabase
            .from('agent_status_log')
            .select('user_id, status, changed_at')
            .eq('account_id', accountId)
            .gte('changed_at', new Date(window.start).toISOString())
            .lte('changed_at', new Date(window.end).toISOString())
            .order('changed_at', { ascending: true })
            .limit(20000),
          supabase
            .from('conversations')
            .select('assigned_agent_id')
            .eq('account_id', accountId)
            .in('status', ['open', 'pending', 'escalated', 'snoozed'])
            .not('assigned_agent_id', 'is', null)
            .limit(5000),
        ]);

      if (shiftsRes.error) {
        setMissingMigration(shiftsRes.error.code === '42P01');
        if (shiftsRes.error.code !== '42P01') {
          console.error('[atc/wfm] shifts:', shiftsRes.error);
          setError('No se pudieron cargar los turnos.');
        }
      } else {
        setMissingMigration(false);
        setShifts((shiftsRes.data ?? []) as ShiftRow[]);
      }

      if (eventsRes.error && eventsRes.error.code !== '42P01') {
        console.error('[atc/wfm] status log:', eventsRes.error);
      }
      setEvents(
        (
          (eventsRes.data ?? []) as {
            user_id: string;
            status: string;
            changed_at: string;
          }[]
        )
          .filter((row) => isAgentStatus(row.status))
          .map((row) => ({
            user_id: row.user_id,
            status: row.status as AgentStatus,
            changed_at: row.changed_at,
          }))
      );

      if (chatsRes.error) {
        console.error('[atc/wfm] chats:', chatsRes.error);
      }
      const counts: Record<string, number> = {};
      for (const row of (chatsRes.data ?? []) as {
        assigned_agent_id: string | null;
      }[]) {
        if (!row.assigned_agent_id) continue;
        counts[row.assigned_agent_id] =
          (counts[row.assigned_agent_id] ?? 0) + 1;
      }

      setRoster(
        (rosterData ?? []).filter(
          (row) => row.role !== 'viewer' && row.role !== 'seller',
        ),
      );
      setPresence(presenceData);
      setOpenChats(counts);
      setNow(at);
      setError(null);
      setLoading(false);
      setRefreshing(false);
    },
    [accountId, periodDays, supabase]
  );

  useEffect(() => {
    const timer = setTimeout(() => void load(), 0);
    return () => clearTimeout(timer);
  }, [load]);

  // Refresco automático de la foto en vivo; los turnos son semanales.
  useEffect(() => {
    const interval = setInterval(() => void load(true), 60_000);
    return () => clearInterval(interval);
  }, [load]);

  const presenceByUser = useMemo(
    () => new Map(presence.map((row) => [row.user_id, row])),
    [presence]
  );

  const activeMap = useMemo(() => {
    const map = new Map<string, { start: number; end: number }>();
    for (const shift of activeShiftsAt(shifts, now)) {
      map.set(shift.user_id, { start: shift.start, end: shift.end });
    }
    return map;
  }, [shifts, now]);

  const adherenceRows = useMemo(() => {
    if (roster.length === 0) return new Map<string, AdherenceRow>();
    const window = wfmWindow(periodDays, now);
    const report = computeAdherenceReport(
      roster.map((member) => member.user_id),
      {
        windowStart: window.start,
        windowEnd: window.end,
        shifts,
        events,
        calls: [],
      }
    );
    return new Map(report.map((row) => [row.user_id, row]));
  }, [roster, periodDays, now, shifts, events]);

  const rows = useMemo<LiveRow[]>(() => {
    return roster
      .map((member) => {
        const row = presenceByUser.get(member.user_id);
        const presenceState = derivePresence(
          row?.status,
          row?.last_seen_at,
          now
        );
        const connected = presenceState !== 'offline';
        const active = activeMap.get(member.user_id) ?? null;
        const agentStatus: AgentStatus = row?.agent_status ?? 'available';

        return {
          member,
          connected,
          away: presenceState === 'away',
          agentStatus,
          onShift: Boolean(active),
          shiftStart: active?.start ?? null,
          shiftEnd: active?.end ?? null,
          nextStart: active
            ? null
            : nextShiftStartMs(shifts, member.user_id, now),
          openChats: openChats[member.user_id] ?? 0,
          adherence: adherenceRows.get(member.user_id) ?? null,
        };
      })
      .sort((a, b) => {
        if (a.onShift !== b.onShift) return a.onShift ? -1 : 1;
        if (a.connected !== b.connected) return a.connected ? -1 : 1;
        return a.member.name.localeCompare(b.member.name, 'es');
      });
  }, [
    roster,
    presenceByUser,
    now,
    activeMap,
    shifts,
    openChats,
    adherenceRows,
  ]);

  const coverage = useMemo(() => {
    return {
      scheduled: rows.filter((row) => row.onShift).length,
      connected: rows.filter((row) => row.connected).length,
      available: rows.filter(
        (row) => row.onShift && row.connected && row.agentStatus === 'available'
      ).length,
      onBreak: rows.filter(
        (row) => row.connected && row.agentStatus === 'break'
      ).length,
      offShiftConnected: rows.filter((row) => row.connected && !row.onShift)
        .length,
      shiftOffline: rows.filter((row) => row.onShift && !row.connected).length,
      chats: rows.reduce((sum, row) => sum + row.openChats, 0),
    };
  }, [rows]);

  const periodSummary = useMemo(() => {
    const values = [...adherenceRows.values()];
    const scheduled = values.reduce(
      (sum, row) => sum + row.scheduledSeconds,
      0
    );
    const workInShift = values.reduce(
      (sum, row) => sum + (row.adherence ?? 0) * row.scheduledSeconds,
      0
    );
    const connected = values.reduce((sum, row) => sum + row.loggedSeconds, 0);
    const available = values.reduce(
      (sum, row) => sum + row.availableSeconds,
      0
    );
    const pauses = values.reduce((sum, row) => sum + row.breakSeconds, 0);
    return {
      scheduled,
      connected,
      available,
      pauses,
      adherence: scheduled > 0 ? Math.min(1, workInShift / scheduled) : null,
    };
  }, [adherenceRows]);

  if (authLoading || loading) {
    return (
      <div className="text-muted-foreground flex items-center justify-center gap-2 py-24 text-sm">
        <Loader2 className="h-4 w-4 animate-spin" />
        Cargando cobertura…
      </div>
    );
  }

  if (!canView) {
    return (
      <div className="space-y-5 p-4 md:p-6">
        <h1 className="text-xl font-semibold tracking-tight">WFM de ATC</h1>
        <div className="border-border text-muted-foreground rounded-xl border p-6 text-sm">
          Solo dueños, administradores y supervisores pueden ver la cobertura y los
          turnos del equipo.
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5 p-4 md:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">WFM de ATC</h1>
          <p className="text-muted-foreground text-sm">
            Quién está en turno, conectado y disponible para el chat. Hora de
            Venezuela (America/Caracas).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="border-border flex rounded-md border p-0.5">
            {([1, 7, 30] as const).map((days) => (
              <button
                key={days}
                type="button"
                onClick={() => setPeriodDays(days)}
                className={`rounded px-2.5 py-1 text-xs font-medium transition ${
                  periodDays === days
                    ? 'bg-primary text-primary-foreground'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {days === 1 ? 'Hoy' : `${days} días`}
              </button>
            ))}
          </div>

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

          <Button
            variant="outline"
            size="sm"
            render={<Link href="/telefonia/adherencia" />}
          >
            <CalendarClock className="mr-2 h-4 w-4" />
            Planificar turnos
            <ExternalLink className="ml-2 h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      {missingMigration && (
        <div className="flex items-start gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
          <div>
            <p className="font-medium text-amber-700 dark:text-amber-300">
              Faltan los turnos (migración 120)
            </p>
            <p className="text-muted-foreground">
              Aplique el SQL de adherencia para ver la cobertura. Mientras
              tanto, la bandeja sigue operando.
            </p>
          </div>
        </div>
      )}

      {error && (
        <div className="border-destructive/40 bg-destructive/10 text-destructive rounded-lg border px-4 py-3 text-sm">
          {error}
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-6">
        <Kpi
          label="En turno ahora"
          value={coverage.scheduled}
          hint="Turno planificado vigente"
        />
        <Kpi
          label="Conectados"
          value={coverage.connected}
          hint="Con señal en los últimos 75 s"
        />
        <Kpi
          label="Disponibles"
          value={coverage.available}
          hint="En turno y listos para recibir chats"
          tone="text-emerald-600 dark:text-emerald-400"
        />
        <Kpi
          label="En pausa"
          value={coverage.onBreak}
          hint="Pausa registrada por el agente"
          tone="text-amber-600 dark:text-amber-400"
        />
        <Kpi
          label="Fuera de turno"
          value={coverage.offShiftConnected}
          hint="Conectados sin turno vigente"
          tone="text-sky-600 dark:text-sky-400"
        />
        <Kpi
          label="Chats abiertos"
          value={coverage.chats}
          hint="Asignados a este equipo"
        />
      </div>

      {coverage.shiftOffline > 0 && (
        <div className="flex items-start gap-3 rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-600 dark:text-red-400" />
          <div>
            <p className="font-medium text-red-700 dark:text-red-300">
              {coverage.shiftOffline === 1
                ? '1 agente está en turno pero desconectado'
                : `${coverage.shiftOffline} agentes están en turno pero desconectados`}
            </p>
            <p className="text-muted-foreground">
              Revise si la bandeja queda sin cobertura o si el turno está mal
              planificado.
            </p>
          </div>
        </div>
      )}

      <Panel
        title="Cobertura en vivo"
        subtitle="Estado real de cada agente del negocio; los espectadores no se cuentan."
        actions={
          <span className="text-muted-foreground text-xs">
            {caracasTime(now)} · se actualiza cada minuto
          </span>
        }
        bodyClassName="p-0"
      >
        {rows.length === 0 ? (
          <div className="px-5 py-12 text-center">
            <Users className="text-muted-foreground/60 mx-auto h-8 w-8" />
            <p className="mt-2 text-sm font-medium">Sin agentes visibles</p>
            <p className="text-muted-foreground mt-1 text-xs">
              Invite al menos un agente para ver la cobertura.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Agente</TableHead>
                  <TableHead>Ahora</TableHead>
                  <TableHead>Turno vigente</TableHead>
                  <TableHead>Próximo turno</TableHead>
                  <TableHead className="text-center">Chats</TableHead>
                  <TableHead className="text-right">Adherencia</TableHead>
                  <TableHead className="text-right">Conectado</TableHead>
                  <TableHead className="text-right">Disponible</TableHead>
                  <TableHead className="text-right">Pausa</TableHead>
                </TableRow>
              </TableHeader>

              <TableBody>
                {rows.map((row) => (
                  <TableRow key={row.member.user_id}>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <span className="font-medium">{row.member.name}</span>
                        <span className="text-muted-foreground text-[10px] uppercase">
                          {ROLE_LABEL[row.member.role] ?? row.member.role}
                        </span>
                      </div>
                    </TableCell>

                    <TableCell>{coverageBadge(row)}</TableCell>

                    <TableCell className="text-xs tabular-nums">
                      {row.onShift && row.shiftStart && row.shiftEnd
                        ? `${caracasTime(row.shiftStart)}–${caracasTime(row.shiftEnd)}`
                        : '—'}
                    </TableCell>

                    <TableCell className="text-muted-foreground text-xs">
                      {row.onShift
                        ? `Hasta ${row.shiftEnd ? caracasTime(row.shiftEnd) : '—'}`
                        : row.nextStart
                          ? caracasDayTime(row.nextStart)
                          : 'Sin turno planificado'}
                    </TableCell>

                    <TableCell className="text-center text-xs tabular-nums">
                      {row.openChats > 0 ? (
                        <Badge variant="outline">{row.openChats}</Badge>
                      ) : (
                        <span className="text-muted-foreground">0</span>
                      )}
                    </TableCell>

                    <TableCell className="text-right">
                      <span
                        className={`text-xs font-medium tabular-nums ${adherenceTone(
                          row.adherence?.adherence ?? null
                        )}`}
                      >
                        {formatRatio(row.adherence?.adherence ?? null)}
                      </span>
                    </TableCell>

                    <TableCell className="text-muted-foreground text-right text-xs tabular-nums">
                      {duration(row.adherence?.loggedSeconds ?? 0)}
                    </TableCell>

                    <TableCell className="text-muted-foreground text-right text-xs tabular-nums">
                      {duration(row.adherence?.availableSeconds ?? 0)}
                    </TableCell>

                    <TableCell className="text-muted-foreground text-right text-xs tabular-nums">
                      {duration(row.adherence?.breakSeconds ?? 0)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </Panel>

      <Panel
        title={
          periodDays === 1
            ? 'Adherencia de hoy'
            : `Adherencia de ${periodDays} días`
        }
        subtitle="Trabajo dentro del turno ÷ tiempo planificado. Solo cuentan los estados registrados."
      >
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
          <SmallStat
            label="Adherencia del equipo"
            value={formatRatio(periodSummary.adherence)}
            tone={adherenceTone(periodSummary.adherence)}
          />
          <SmallStat
            label="Programado"
            value={duration(periodSummary.scheduled)}
          />
          <SmallStat
            label="Conectado"
            value={duration(periodSummary.connected)}
          />
          <SmallStat
            label="Disponible"
            value={duration(periodSummary.available)}
          />
          <SmallStat label="Pausa" value={duration(periodSummary.pauses)} />
        </div>
        <p className="text-muted-foreground mt-4 text-xs">
          La ventana empieza a las 00:00 de Caracas. Si un agente no tiene turno
          planificado, su adherencia queda en «—»: no se inventa un denominador.
        </p>
      </Panel>

      <p className="text-muted-foreground flex items-center gap-2 text-xs">
        <CalendarClock className="h-3.5 w-3.5" />
        Los turnos son los mismos de Telefonía. ATC los reutiliza para no
        duplicar la planificación.
      </p>
    </div>
  );
}

function Kpi({
  label,
  value,
  hint,
  tone,
}: {
  label: string;
  value: number;
  hint: string;
  tone?: string;
}) {
  return (
    <div className="border-border bg-card rounded-xl border px-4 py-3">
      <p className="text-muted-foreground text-[11px] tracking-wide uppercase">
        {label}
      </p>
      <p className={`mt-1 text-2xl font-semibold tabular-nums ${tone ?? ''}`}>
        {value}
      </p>
      <p className="text-muted-foreground mt-0.5 text-[11px]">{hint}</p>
    </div>
  );
}

function SmallStat({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone?: string;
}) {
  return (
    <div className="border-border rounded-lg border px-3 py-2">
      <p className="text-muted-foreground text-[10px] tracking-wide uppercase">
        {label}
      </p>
      <p className={`mt-0.5 text-lg font-semibold tabular-nums ${tone ?? ''}`}>
        {value}
      </p>
    </div>
  );
}
