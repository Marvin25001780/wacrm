'use client';

// ============================================================
// Supervisión en vivo de ATC — tiempo muerto, pausas y conexión.
//
// Muestra lo que el supervisor necesita para intervenir a tiempo:
//   * alertas por tiempo muerto (Disponible sin llamada ni chat),
//     pausas (baño, descanso, almuerzo) y conexión prolongada;
//   * umbrales por negocio editables aquí mismo (minutos);
//   * estado real de cada agente con dispositivo, IP, inicio de
//     sesión y última actividad.
//
// Los tiempos se calculan en el cliente a partir de marcas de
// tiempo reales (`computeAtcSupervision`) para que avancen cada
// segundo sin volver a consultar la base de datos.
// ============================================================

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CircleDot,
  Clock,
  Coffee,
  Gauge,
  Loader2,
  RefreshCw,
  Save,
  Users,
  Wifi,
} from 'lucide-react';

import { MetricCard } from '@/components/dashboard/metric-card';
import { Panel } from '@/components/metrics/panel';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useAuth } from '@/hooks/use-auth';
import {
  ATC_SUPERVISION_THRESHOLD_FIELDS,
  ATC_SUPERVISION_THRESHOLD_LIMITS,
  computeAtcSupervision,
  DEFAULT_ATC_SUPERVISION_THRESHOLDS,
  formatElapsed,
  parseAtcThresholds,
  supervisionAlertLabel,
  type AtcSupervisionResponse,
  type AtcSupervisionThresholds,
  type SupervisionAlertKind,
} from '@/lib/atc/supervision';
import { pauseReasonLabel } from '@/lib/telephony/adherence';
import { cn } from '@/lib/utils';
import { agentStatusLabel, type AgentStatus } from '@/types';

/** Cada cuánto se consulta el estado del equipo. */
const REFRESH_MS = 5_000;
/** Cada cuánto avanzan los cronómetros en pantalla. */
const TICK_MS = 1_000;

const ROLE_LABEL: Record<string, string> = {
  owner: 'Dueño',
  admin: 'Admin',
  supervisor: 'Supervisor',
  agent: 'Agente',
  viewer: 'Espectador',
};

const PRESENCE_LABEL: Record<string, string> = {
  online: 'Conectado',
  away: 'Ausente',
  offline: 'Desconectado',
};

const STATUS_DOT: Record<AgentStatus, string> = {
  available: 'bg-emerald-500',
  busy: 'bg-primary',
  wrap_up: 'bg-amber-500',
  break: 'bg-slate-400',
};

const ALERT_TONE: Record<SupervisionAlertKind, string> = {
  dead_time:
    'border-red-300/60 bg-red-50 text-red-700 dark:bg-red-950/30 dark:text-destructive',
  pause_bathroom:
    'border-amber-300/60 bg-amber-50 text-amber-800 dark:bg-amber-950/30 dark:text-amber-200',
  pause_break:
    'border-amber-300/60 bg-amber-50 text-amber-800 dark:bg-amber-950/30 dark:text-amber-200',
  lunch:
    'border-sky-300/60 bg-sky-50 text-sky-700 dark:bg-sky-950/30 dark:text-sky-200',
  connection:
    'border-violet-300/60 bg-violet-50 text-violet-700 dark:bg-violet-950/30 dark:text-violet-200',
};

const CARACAS_DATE_TIME = new Intl.DateTimeFormat('es-VE', {
  timeZone: 'America/Caracas',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

function formatDateTime(iso: string | null): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return CARACAS_DATE_TIME.format(date);
}

function secondsSinceIso(iso: string | null, nowMs: number): number | null {
  if (!iso) return null;
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return null;
  return Math.max(0, Math.floor((nowMs - at) / 1000));
}

type ThresholdDraft = Record<keyof AtcSupervisionThresholds, string>;

function toDraft(thresholds: AtcSupervisionThresholds): ThresholdDraft {
  return {
    deadTimeMinutes: String(thresholds.deadTimeMinutes),
    bathroomMinutes: String(thresholds.bathroomMinutes),
    breakMinutes: String(thresholds.breakMinutes),
    lunchMinutes: String(thresholds.lunchMinutes),
    connectionMinutes: String(thresholds.connectionMinutes),
  };
}

export default function AtcSupervisionPage() {
  const { loading: authLoading, canSupervise } = useAuth();

  const [data, setData] = useState<AtcSupervisionResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [auto, setAuto] = useState(true);
  const [nowTick, setNowTick] = useState(() => Date.now());

  const [draft, setDraft] = useState<ThresholdDraft>(() =>
    toDraft(DEFAULT_ATC_SUPERVISION_THRESHOLDS)
  );
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);
  const draftDirtyRef = useRef(false);

  const refresh = useCallback(async (isBackground = false) => {
    if (isBackground) {
      setRefreshing(true);
    }
    try {
      const res = await fetch('/api/atc/supervision', { cache: 'no-store' });
      const body = (await res.json().catch(() => ({}))) as
        | AtcSupervisionResponse
        | { error?: string };
      if (!res.ok) {
        setError(
          ('error' in body && body.error) ||
            'No se pudo cargar la supervisión en vivo.'
        );
        return;
      }
      const payload = body as AtcSupervisionResponse;
      setData(payload);
      if (!draftDirtyRef.current) {
        setDraft(toDraft(payload.thresholds));
      }
      setNowTick(Date.now());
      setError(null);
    } catch {
      setError('Sin conexión: no se pudo actualizar la supervisión.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    if (!canSupervise) return;
    const timer = setTimeout(() => void refresh(), 0);
    return () => clearTimeout(timer);
  }, [canSupervise, refresh]);

  useEffect(() => {
    if (!auto || !canSupervise) return;
    const id = setInterval(() => void refresh(true), REFRESH_MS);
    return () => clearInterval(id);
  }, [auto, canSupervise, refresh]);

  useEffect(() => {
    const id = setInterval(() => setNowTick(Date.now()), TICK_MS);
    return () => clearInterval(id);
  }, []);

  const snapshot = useMemo(() => {
    if (!data) return null;
    return computeAtcSupervision(data.agents, data.thresholds, nowTick);
  }, [data, nowTick]);

  const alerts = snapshot?.alerts ?? [];
  const agents = snapshot?.agents ?? [];

  const onlineCount = agents.filter(
    (agent) => agent.presence !== 'offline'
  ).length;
  const deadTimeCount = agents.filter(
    (agent) => agent.dead_time_seconds !== null
  ).length;
  const pauseCount = agents.filter(
    (agent) => agent.pause_seconds !== null
  ).length;

  const updateDraft = (
    key: keyof AtcSupervisionThresholds,
    value: string
  ) => {
    draftDirtyRef.current = true;
    setSavedNotice(false);
    setSaveError(null);
    setDraft((current) => ({ ...current, [key]: value }));
  };

  const saveThresholds = async () => {
    const parsed = parseAtcThresholds(draft);
    if (parsed.errors.length > 0) {
      setSaveError(parsed.errors.join(' '));
      setSavedNotice(false);
      return;
    }
    setSaving(true);
    setSaveError(null);
    setSavedNotice(false);
    try {
      const res = await fetch('/api/atc/supervision', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(parsed.thresholds),
      });
      const body = (await res.json().catch(() => ({}))) as
        | { thresholds?: AtcSupervisionThresholds; error?: string }
        | null;
      if (!res.ok || !body?.thresholds) {
        setSaveError(
          body?.error || 'No se pudieron guardar los umbrales.'
        );
        return;
      }
      draftDirtyRef.current = false;
      setDraft(toDraft(body.thresholds));
      setData((current) =>
        current ? { ...current, thresholds: body.thresholds! } : current
      );
      setSavedNotice(true);
    } catch {
      setSaveError('Sin conexión: no se pudieron guardar los umbrales.');
    } finally {
      setSaving(false);
    }
  };

  if (authLoading) {
    return (
      <div className="text-muted-foreground flex items-center gap-2 py-12 text-sm">
        <Loader2 className="h-4 w-4 animate-spin" /> Cargando…
      </div>
    );
  }

  if (!canSupervise) {
    return (
      <div className="space-y-5">
        <h2 className="text-foreground text-lg font-semibold">
          Supervisión en vivo
        </h2>
        <div className="border-border text-muted-foreground rounded-xl border p-6 text-sm">
          Solo dueños, administradores y supervisores pueden ver la supervisión
          en vivo: tiempo muerto, pausas y conexión de los agentes.
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-foreground text-lg font-semibold">
            Supervisión en vivo
          </h2>
          <p className="text-muted-foreground mt-1 max-w-2xl text-sm">
            Alertas de tiempo muerto, pausas (baño, descanso, almuerzo) y
            conexión de los agentes. Se actualiza cada {REFRESH_MS / 1000}{' '}
            segundos; los cronómetros avanzan cada segundo.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant={auto ? 'default' : 'outline'}
            size="sm"
            onClick={() => setAuto((current) => !current)}
            aria-pressed={auto}
          >
            <CircleDot
              className={cn('mr-1.5 h-3.5 w-3.5', auto && 'animate-pulse')}
            />
            {auto ? 'En vivo' : 'Pausado'}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void refresh(true)}
            disabled={refreshing}
          >
            {refreshing ? (
              <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
            )}
            Actualizar
          </Button>
        </div>
      </div>

      {error ? (
        <div className="flex items-start gap-3 rounded-xl border border-red-300/60 bg-red-50 p-4 text-red-800 dark:bg-red-950/30 dark:text-destructive">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" />
          <p className="text-sm">{error}</p>
        </div>
      ) : null}

      {data?.migrationMissing ? (
        <div className="flex items-start gap-3 rounded-xl border border-amber-300/60 bg-amber-50 p-4 text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" />
          <p className="text-sm">
            Falta aplicar la migración 161_atc_supervision.sql (umbrales por
            negocio) o 158_user_sessions.sql (sesiones). Mientras tanto se usan
            los umbrales por defecto y no se ve el inicio de sesión.
          </p>
        </div>
      ) : null}

      {data?.statusLogMissing ? (
        <div className="flex items-start gap-3 rounded-xl border border-amber-300/60 bg-amber-50 p-4 text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" />
          <p className="text-sm">
            No se pudo leer la bitácora de estados o las llamadas activas: el
            tiempo en cada estado y las alertas de tiempo muerto pueden quedar
            sin calcular.
          </p>
        </div>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard
          title="Conectados"
          value={String(onlineCount)}
          icon={Users}
          subtitle={`${agents.length} miembros operativos`}
        />
        <MetricCard
          title="En alerta"
          value={String(alerts.length)}
          icon={AlertTriangle}
          subtitle={
            alerts.length === 0
              ? 'Nadie supera los umbrales.'
              : 'Alertas activas para revisar.'
          }
        />
        <MetricCard
          title="Tiempo muerto"
          value={String(deadTimeCount)}
          icon={Clock}
          subtitle={`Umbral: ${data?.thresholds.deadTimeMinutes ?? DEFAULT_ATC_SUPERVISION_THRESHOLDS.deadTimeMinutes} min disponible sin trabajo`}
        />
        <MetricCard
          title="En pausa"
          value={String(pauseCount)}
          icon={Coffee}
          subtitle="Baño, descanso, almuerzo u otro motivo"
        />
      </div>

      <Panel
        title="Alertas en vivo"
        subtitle="Ordenadas por cuánto exceden su umbral."
        bodyClassName={alerts.length === 0 ? 'p-5' : 'p-0'}
      >
        {alerts.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            Sin alertas: nadie supera los umbrales configurados en este momento.
          </p>
        ) : (
          <ul className="divide-border divide-y">
            {alerts.map((alert) => (
              <li
                key={alert.id}
                className="flex flex-wrap items-start justify-between gap-3 px-5 py-3"
              >
                <div className="flex min-w-0 items-start gap-3">
                  <span
                    className={cn(
                      'mt-1.5 h-2 w-2 shrink-0 rounded-full',
                      alert.kind === 'dead_time'
                        ? 'bg-red-500'
                        : alert.kind === 'connection'
                          ? 'bg-violet-500'
                          : 'bg-amber-500'
                    )}
                  />
                  <div className="min-w-0">
                    <p className="text-foreground text-sm font-medium">
                      {alert.agent_name}
                    </p>
                    <p className="text-muted-foreground text-xs">
                      {alert.message}
                    </p>
                  </div>
                </div>
                <Badge
                  variant="outline"
                  className={cn('font-medium', ALERT_TONE[alert.kind])}
                >
                  {supervisionAlertLabel(alert.kind)}
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <Panel
        title="Agentes"
        subtitle="Presencia, estado, tiempo en el estado, sesión y carga actual."
        bodyClassName="p-0"
      >
        {loading && !data ? (
          <div className="text-muted-foreground flex items-center gap-2 p-5 text-sm">
            <Loader2 className="h-4 w-4 animate-spin" /> Cargando equipo…
          </div>
        ) : agents.length === 0 ? (
          <p className="text-muted-foreground p-5 text-sm">
            El negocio no tiene miembros operativos visibles.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Agente</TableHead>
                  <TableHead>Estado</TableHead>
                  <TableHead>Tiempo en estado</TableHead>
                  <TableHead>Pausa</TableHead>
                  <TableHead>Conexión</TableHead>
                  <TableHead>Sesión</TableHead>
                  <TableHead>Carga</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {agents.map((agent) => {
                  const statusSeconds =
                    agent.presence === 'offline'
                      ? null
                      : secondsSinceIso(agent.status_changed_at, nowTick);
                  const hasAlert = agent.alerts.length > 0;
                  return (
                    <TableRow
                      key={agent.user_id}
                      className={cn(
                        hasAlert && 'bg-amber-50/40 dark:bg-amber-950/10'
                      )}
                    >
                      <TableCell>
                        <div className="flex items-start gap-2">
                          <span
                            className={cn(
                              'mt-1.5 h-2 w-2 shrink-0 rounded-full',
                              STATUS_DOT[agent.agent_status]
                            )}
                          />
                          <div className="min-w-0">
                            <p className="text-foreground text-sm font-medium">
                              {agent.name}
                            </p>
                            <p className="text-muted-foreground text-[11px]">
                              {ROLE_LABEL[agent.role] ?? agent.role} ·{' '}
                              {PRESENCE_LABEL[agent.presence] ??
                                agent.presence}
                            </p>
                          </div>
                        </div>
                      </TableCell>
                      <TableCell>
                        <p className="text-foreground text-xs font-medium">
                          {agentStatusLabel(agent.agent_status)}
                        </p>
                        {agent.agent_status === 'break' &&
                        agent.status_reason ? (
                          <p className="text-muted-foreground text-[11px]">
                            {pauseReasonLabel(agent.status_reason)}
                          </p>
                        ) : null}
                        {agent.alerts.length > 0 ? (
                          <div className="mt-1 flex flex-wrap gap-1">
                            {agent.alerts.map((alert) => (
                              <Badge
                                key={alert.id}
                                variant="outline"
                                className={cn(
                                  'px-1.5 py-0 text-[10px]',
                                  ALERT_TONE[alert.kind]
                                )}
                              >
                                {supervisionAlertLabel(alert.kind)}
                              </Badge>
                            ))}
                          </div>
                        ) : null}
                      </TableCell>
                      <TableCell className="text-xs tabular-nums">
                        {formatElapsed(statusSeconds)}
                      </TableCell>
                      <TableCell className="text-xs tabular-nums">
                        {agent.pause_seconds !== null
                          ? formatElapsed(agent.pause_seconds)
                          : '—'}
                      </TableCell>
                      <TableCell className="text-xs tabular-nums">
                        {agent.connected_seconds !== null
                          ? formatElapsed(agent.connected_seconds)
                          : '—'}
                      </TableCell>
                      <TableCell>
                        <p className="text-foreground text-xs">
                          {agent.device_label || 'Dispositivo no informado'}
                        </p>
                        <p className="text-muted-foreground text-[11px]">
                          IP: {agent.ip || '—'}
                        </p>
                        <p className="text-muted-foreground text-[11px]">
                          Inicio: {formatDateTime(agent.connected_at)}
                        </p>
                        <p className="text-muted-foreground text-[11px]">
                          Última actividad: {formatDateTime(agent.last_seen_at)}
                        </p>
                      </TableCell>
                      <TableCell className="text-xs">
                        <p className="text-foreground">
                          {agent.open_conversations}{' '}
                          {agent.open_conversations === 1
                            ? 'conversación abierta'
                            : 'conversaciones abiertas'}
                        </p>
                        {agent.active_call ? (
                          <p className="text-muted-foreground text-[11px]">
                            Llamada en curso
                            {agent.active_call.number
                              ? ` · ${agent.active_call.number}`
                              : ''}
                          </p>
                        ) : (
                          <p className="text-muted-foreground text-[11px]">
                            Sin llamada activa
                          </p>
                        )}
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
        title="Umbrales de alerta"
        subtitle="Se guardan por negocio y aplican a todos los supervisores. Valores en minutos."
        actions={
          <Button
            size="sm"
            onClick={() => void saveThresholds()}
            disabled={saving}
          >
            {saving ? (
              <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
            ) : (
              <Save className="mr-1.5 h-3.5 w-3.5" />
            )}
            Guardar umbrales
          </Button>
        }
      >
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {ATC_SUPERVISION_THRESHOLD_FIELDS.map((field) => {
            const limit = ATC_SUPERVISION_THRESHOLD_LIMITS[field.key];
            const inputId = `threshold-${field.key}`;
            return (
              <div key={field.key} className="space-y-1.5">
                <Label htmlFor={inputId}>{field.label}</Label>
                <div className="flex items-center gap-2">
                  <Input
                    id={inputId}
                    type="number"
                    inputMode="numeric"
                    min={limit.min}
                    max={limit.max}
                    step={1}
                    value={draft[field.key]}
                    onChange={(event) =>
                      updateDraft(field.key, event.target.value)
                    }
                    className="w-28 tabular-nums"
                  />
                  <span className="text-muted-foreground text-xs">
                    min ({limit.min}–{limit.max})
                  </span>
                </div>
                <p className="text-muted-foreground text-xs">{field.help}</p>
              </div>
            );
          })}
        </div>
        {saveError ? (
          <p className="mt-4 text-sm text-red-700 dark:text-destructive">
            {saveError}
          </p>
        ) : null}
        {savedNotice ? (
          <p className="mt-4 flex items-center gap-1.5 text-sm text-emerald-700 dark:text-emerald-400">
            <Gauge className="h-4 w-4" /> Umbrales guardados. Las alertas se
            recalculan en el próximo refresco.
          </p>
        ) : null}
        {data?.updated_at ? (
          <p className="text-muted-foreground mt-3 flex items-center gap-1.5 text-xs">
            <Wifi className="h-3.5 w-3.5" /> Última lectura:{' '}
            {formatDateTime(data.updated_at)}
          </p>
        ) : null}
      </Panel>
    </div>
  );
}
