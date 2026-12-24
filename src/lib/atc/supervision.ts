// ============================================================
// Supervisión en vivo de ATC — lógica pura y testeable.
//
// Calcula, a partir de las filas reales del negocio, cuánto lleva
// cada agente en su estado y qué alertas deben ver los supervisores:
//   * tiempo muerto: conectado, Disponible, sin llamada activa y sin
//     conversaciones abiertas asignadas;
//   * pausas: baño, descanso u otro motivo, y almuerzo;
//   * conexión: tiempo desde el inicio de la sesión activa.
//
// No inventa datos: si falta la marca de tiempo del cambio de estado
// (`status_changed_at`), el tiempo queda en `null` y no alerta.
// ============================================================

import type { AgentStatus } from '@/types';
import { pauseReasonLabel } from '@/lib/telephony/adherence';

export interface AtcSupervisionThresholds {
  /** Minutos en Disponible sin llamada ni conversación abierta asignada. */
  deadTimeMinutes: number;
  /** Minutos máximos en pausa con motivo baño. */
  bathroomMinutes: number;
  /** Minutos máximos en pausa/descanso u otros motivos. */
  breakMinutes: number;
  /** Minutos máximos en pausa con motivo almuerzo. */
  lunchMinutes: number;
  /** Minutos máximos de conexión continua desde el inicio de sesión. */
  connectionMinutes: number;
}

export const DEFAULT_ATC_SUPERVISION_THRESHOLDS: AtcSupervisionThresholds = {
  deadTimeMinutes: 1,
  bathroomMinutes: 15,
  breakMinutes: 15,
  lunchMinutes: 60,
  connectionMinutes: 480,
};

export const ATC_SUPERVISION_THRESHOLD_LIMITS: Record<
  keyof AtcSupervisionThresholds,
  { min: number; max: number }
> = {
  deadTimeMinutes: { min: 1, max: 240 },
  bathroomMinutes: { min: 1, max: 240 },
  breakMinutes: { min: 1, max: 240 },
  lunchMinutes: { min: 1, max: 480 },
  connectionMinutes: { min: 15, max: 1440 },
};

export const ATC_SUPERVISION_THRESHOLD_FIELDS: {
  key: keyof AtcSupervisionThresholds;
  label: string;
  help: string;
}[] = [
  {
    key: 'deadTimeMinutes',
    label: 'Tiempo muerto',
    help: 'Disponible, conectado y sin llamada ni conversación abierta asignada.',
  },
  {
    key: 'bathroomMinutes',
    label: 'Pausa de baño',
    help: 'Alerta si la pausa con motivo «Baño» supera este tiempo.',
  },
  {
    key: 'breakMinutes',
    label: 'Pausa o descanso',
    help: 'Descanso y demás motivos de pausa (capacitación, reunión, otro).',
  },
  {
    key: 'lunchMinutes',
    label: 'Almuerzo',
    help: 'Alerta si la pausa con motivo «Almuerzo» supera este tiempo.',
  },
  {
    key: 'connectionMinutes',
    label: 'Conexión continua',
    help: 'Tiempo conectado desde el inicio de la sesión activa.',
  },
];

function parseIntStrict(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isInteger(value) ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!/^\d{1,5}$/.test(trimmed)) return null;
    return Number(trimmed);
  }
  return null;
}

/**
 * Valida y normaliza los umbrales. Acepta números o cadenas numéricas.
 * Las claves ausentes toman el valor por defecto; los valores fuera de
 * rango o no enteros se reportan en `errors`.
 */
export function parseAtcThresholds(input: unknown): {
  thresholds: AtcSupervisionThresholds;
  errors: string[];
} {
  const source =
    input && typeof input === 'object'
      ? (input as Record<string, unknown>)
      : {};
  const thresholds: AtcSupervisionThresholds = {
    ...DEFAULT_ATC_SUPERVISION_THRESHOLDS,
  };
  const errors: string[] = [];

  for (const field of ATC_SUPERVISION_THRESHOLD_FIELDS) {
    if (!(field.key in source) || source[field.key] === undefined) continue;
    const value = parseIntStrict(source[field.key]);
    const limit = ATC_SUPERVISION_THRESHOLD_LIMITS[field.key];
    if (value === null || value < limit.min || value > limit.max) {
      errors.push(
        `${field.label}: debe ser un número entero entre ${limit.min} y ${limit.max} minutos.`
      );
      continue;
    }
    thresholds[field.key] = value;
  }

  return { thresholds, errors };
}

/** "45 s", "12 min 05 s", "1 h 05 min". */
export function formatElapsed(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) {
    return '—';
  }
  const total = Math.max(0, Math.floor(seconds));
  if (total < 60) return `${total} s`;
  const minutes = Math.floor(total / 60);
  const restSeconds = total % 60;
  if (minutes < 60) {
    return restSeconds > 0
      ? `${minutes} min ${String(restSeconds).padStart(2, '0')} s`
      : `${minutes} min`;
  }
  const hours = Math.floor(minutes / 60);
  const restMinutes = minutes % 60;
  return `${hours} h ${String(restMinutes).padStart(2, '0')} min`;
}

export type SupervisionPresence = 'online' | 'away' | 'offline';

export interface SupervisionAgentInput {
  user_id: string;
  name: string;
  role: string;
  presence: SupervisionPresence;
  agent_status: AgentStatus;
  /** Inicio del estado actual según la bitácora (null si no se sabe). */
  status_changed_at: string | null;
  /** Motivo de la pausa actual (solo aplica a `break`). */
  status_reason: string | null;
  active_call: {
    id: string;
    number: string | null;
    started_at: string;
    answered_at: string | null;
  } | null;
  /** Conversaciones abiertas/pendientes/escaladas asignadas al agente. */
  open_conversations: number;
  /** Inicio de la sesión activa (user_sessions.created_at). */
  connected_at: string | null;
  device_label: string | null;
  ip: string | null;
  last_seen_at: string | null;
}

export type SupervisionAlertKind =
  | 'dead_time'
  | 'pause_bathroom'
  | 'pause_break'
  | 'lunch'
  | 'connection';

export interface SupervisionAlert {
  id: string;
  kind: SupervisionAlertKind;
  user_id: string;
  agent_name: string;
  message: string;
  elapsed_seconds: number;
  threshold_seconds: number;
  /** Cuánto excede el umbral (para ordenar). */
  overdue_seconds: number;
}

export interface SupervisionAgentState extends SupervisionAgentInput {
  /** Segundos en tiempo muerto (null si no está en esa condición). */
  dead_time_seconds: number | null;
  /** Segundos en pausa actual (null si no está en pausa). */
  pause_seconds: number | null;
  /** Segundos conectado desde el inicio de sesión (null si offline o sin sesión). */
  connected_seconds: number | null;
  alerts: SupervisionAlert[];
}

export interface SupervisionSnapshot {
  agents: SupervisionAgentState[];
  alerts: SupervisionAlert[];
}

/** Respuesta de GET /api/atc/supervision (supervisor+). */
export interface AtcSupervisionResponse {
  thresholds: AtcSupervisionThresholds;
  agents: SupervisionAgentInput[];
  updated_at: string;
  /** Falta la 161 (umbrales) o la 158 (sesiones). */
  migrationMissing: boolean;
  /** Falta la 120 (bitácora de estados): no se puede medir el tiempo en estado. */
  statusLogMissing: boolean;
}

function secondsSince(iso: string | null, nowMs: number): number | null {
  if (!iso) return null;
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return null;
  return Math.max(0, Math.floor((nowMs - at) / 1000));
}

function breakKind(reason: string | null): {
  kind: SupervisionAlertKind;
  thresholdKey: keyof AtcSupervisionThresholds;
  label: string;
} {
  const normalized = (reason ?? '').trim().toLowerCase();
  if (normalized === 'almuerzo') {
    return { kind: 'lunch', thresholdKey: 'lunchMinutes', label: 'almuerzo' };
  }
  if (normalized === 'bano' || normalized === 'baño') {
    return {
      kind: 'pause_bathroom',
      thresholdKey: 'bathroomMinutes',
      label: 'pausa de baño',
    };
  }
  return {
    kind: 'pause_break',
    thresholdKey: 'breakMinutes',
    label: `pausa: ${pauseReasonLabel(reason)}`,
  };
}

const PRESENCE_ORDER: Record<SupervisionPresence, number> = {
  online: 0,
  away: 1,
  offline: 2,
};

const STATUS_ORDER: Record<AgentStatus, number> = {
  available: 0,
  busy: 1,
  wrap_up: 2,
  break: 3,
};

/**
 * Calcula el estado en vivo y las alertas de cada agente.
 *
 * `nowMs` se inyecta para que el cálculo sea determinista y para que
 * la página pueda refrescar los cronómetros cada segundo sin volver
 * a consultar la base de datos.
 */
export function computeAtcSupervision(
  agents: SupervisionAgentInput[],
  thresholds: AtcSupervisionThresholds,
  nowMs: number
): SupervisionSnapshot {
  const allAlerts: SupervisionAlert[] = [];

  const computed: SupervisionAgentState[] = agents.map((agent) => {
    const online = agent.presence !== 'offline';
    const connectedSeconds = online
      ? secondsSince(agent.connected_at, nowMs)
      : null;
    const statusSeconds = online
      ? secondsSince(agent.status_changed_at, nowMs)
      : null;

    const isDeadTime =
      online &&
      agent.agent_status === 'available' &&
      !agent.active_call &&
      agent.open_conversations === 0;
    const deadTimeSeconds = isDeadTime ? statusSeconds : null;

    const pauseSeconds =
      online && agent.agent_status === 'break' ? statusSeconds : null;

    const alerts: SupervisionAlert[] = [];

    if (
      deadTimeSeconds !== null &&
      deadTimeSeconds >= thresholds.deadTimeMinutes * 60
    ) {
      alerts.push({
        id: `dead_time:${agent.user_id}`,
        kind: 'dead_time',
        user_id: agent.user_id,
        agent_name: agent.name,
        message: `${agent.name} lleva ${formatElapsed(deadTimeSeconds)} en tiempo muerto (umbral ${thresholds.deadTimeMinutes} min).`,
        elapsed_seconds: deadTimeSeconds,
        threshold_seconds: thresholds.deadTimeMinutes * 60,
        overdue_seconds: deadTimeSeconds - thresholds.deadTimeMinutes * 60,
      });
    }

    if (pauseSeconds !== null) {
      const info = breakKind(agent.status_reason);
      const thresholdMinutes = thresholds[info.thresholdKey];
      if (pauseSeconds >= thresholdMinutes * 60) {
        alerts.push({
          id: `${info.kind}:${agent.user_id}`,
          kind: info.kind,
          user_id: agent.user_id,
          agent_name: agent.name,
          message: `${agent.name} lleva ${formatElapsed(pauseSeconds)} en ${info.label} (umbral ${thresholdMinutes} min).`,
          elapsed_seconds: pauseSeconds,
          threshold_seconds: thresholdMinutes * 60,
          overdue_seconds: pauseSeconds - thresholdMinutes * 60,
        });
      }
    }

    if (
      connectedSeconds !== null &&
      connectedSeconds >= thresholds.connectionMinutes * 60
    ) {
      alerts.push({
        id: `connection:${agent.user_id}`,
        kind: 'connection',
        user_id: agent.user_id,
        agent_name: agent.name,
        message: `${agent.name} lleva ${formatElapsed(connectedSeconds)} conectado desde el inicio de su sesión (umbral ${thresholds.connectionMinutes} min).`,
        elapsed_seconds: connectedSeconds,
        threshold_seconds: thresholds.connectionMinutes * 60,
        overdue_seconds:
          connectedSeconds - thresholds.connectionMinutes * 60,
      });
    }

    allAlerts.push(...alerts);

    return {
      ...agent,
      dead_time_seconds: deadTimeSeconds,
      pause_seconds: pauseSeconds,
      connected_seconds: connectedSeconds,
      alerts,
    };
  });

  computed.sort((a, b) => {
    const presenceDiff =
      PRESENCE_ORDER[a.presence] - PRESENCE_ORDER[b.presence];
    if (presenceDiff !== 0) return presenceDiff;
    const alertDiff = b.alerts.length - a.alerts.length;
    if (alertDiff !== 0) return alertDiff;
    const overdue = (state: SupervisionAgentState) =>
      state.alerts.reduce(
        (max, alert) => Math.max(max, alert.overdue_seconds),
        0
      );
    const overdueDiff = overdue(b) - overdue(a);
    if (overdueDiff !== 0) return overdueDiff;
    const statusDiff =
      STATUS_ORDER[a.agent_status] - STATUS_ORDER[b.agent_status];
    if (statusDiff !== 0) return statusDiff;
    return a.name.localeCompare(b.name);
  });

  allAlerts.sort(
    (a, b) =>
      b.overdue_seconds - a.overdue_seconds ||
      a.agent_name.localeCompare(b.agent_name)
  );

  return { agents: computed, alerts: allAlerts };
}

export function supervisionAlertLabel(kind: SupervisionAlertKind): string {
  switch (kind) {
    case 'dead_time':
      return 'Tiempo muerto';
    case 'pause_bathroom':
      return 'Pausa de baño';
    case 'pause_break':
      return 'Pausa';
    case 'lunch':
      return 'Almuerzo';
    case 'connection':
      return 'Conexión prolongada';
  }
}
