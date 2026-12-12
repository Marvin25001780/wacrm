// ============================================================
// Métricas de ATC (migraciones 150 y 151).
//
// Cálculo puro sobre filas reales: no inventa ni estima. Cada
// indicador declara su muestra; si no hay datos suficientes se
// devuelve `null` en vez de un cero engañoso.
//
//   FRT  = primera respuesta humana (first_human_reply_at).
//   AHT  = tiempo de resolución: creación → cierre.
//   RCR  = reaperturas sobre casos con cierre registrado.
//   Escalamiento = hilos con al menos un traspaso de cola.
//   Rebote = escalamientos devueltos sobre los ya decididos.
// ============================================================

import {
  differenceInMinutes,
  eachDayOfInterval,
  endOfDay,
  format,
  isWithinInterval,
  startOfDay,
} from 'date-fns';

export interface AtcConversationMetricRow {
  id: string;
  channel: string | null;
  status: string;
  created_at: string;
  first_human_reply_at: string | null;
  closed_at: string | null;
  last_closed_at: string | null;
  reopen_count: number | null;
  assigned_agent_id: string | null;
  issue_code: string | null;
  close_reason: string | null;
}

export interface AtcEscalationMetricRow {
  id: string;
  status: 'pending' | 'accepted' | 'returned' | 'cancelled';
  conversation_id: string | null;
  to_queue_id: string;
  created_at: string;
  accepted_at: string | null;
  returned_at: string | null;
}

export interface AtcBacklog {
  openNow: number;
  pendingNow: number;
  escalatedNow: number;
  snoozedNow: number;
}

export interface AtcMetrics {
  totals: {
    created: number;
    resolved: number;
    openNow: number;
    pendingNow: number;
    escalatedNow: number;
    snoozedNow: number;
  };
  /** Promedio de minutos hasta la primera respuesta humana. */
  frtMinutes: number | null;
  frtSample: number;
  /** Promedio de horas desde la creación hasta el cierre. */
  resolutionHours: number | null;
  resolutionSample: number;
  /** Reaperturas / casos con cierre registrado en el período. */
  reopenRate: number | null;
  reopenSample: number;
  /** Hilos escalados / hilos creados en el período. */
  escalationRate: number | null;
  /** Rebotes / escalamientos decididos (aceptados + devueltos). */
  bounceRate: number | null;
  bounceSample: number;
  daily: { day: string; created: number; resolved: number }[];
  byChannel: { channel: string; total: number }[];
  byAgent: {
    agentId: string | null;
    total: number;
    resolved: number;
    open: number;
    frtMinutes: number | null;
  }[];
  byQueue: {
    queueId: string;
    total: number;
    pending: number;
    accepted: number;
    returned: number;
    waitMinutes: number | null;
  }[];
  byIssue: { issue: string; total: number }[];
}

const EMPTY_METRICS: AtcMetrics = {
  totals: {
    created: 0,
    resolved: 0,
    openNow: 0,
    pendingNow: 0,
    escalatedNow: 0,
    snoozedNow: 0,
  },
  frtMinutes: null,
  frtSample: 0,
  resolutionHours: null,
  resolutionSample: 0,
  reopenRate: null,
  reopenSample: 0,
  escalationRate: null,
  bounceRate: null,
  bounceSample: 0,
  daily: [],
  byChannel: [],
  byAgent: [],
  byQueue: [],
  byIssue: [],
};

function parseDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function average(values: number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function ratio(numerator: number, denominator: number): number | null {
  if (denominator <= 0) return null;
  return numerator / denominator;
}

export function computeAtcMetrics({
  conversations,
  escalations,
  from,
  to,
  backlog,
}: {
  conversations: AtcConversationMetricRow[];
  escalations: AtcEscalationMetricRow[];
  from: Date;
  to: Date;
  backlog?: AtcBacklog;
}): AtcMetrics {
  const windowStart = startOfDay(from);
  const windowEnd = endOfDay(to);
  const inWindow = (date: Date | null) =>
    Boolean(
      date && isWithinInterval(date, { start: windowStart, end: windowEnd })
    );

  if (conversations.length === 0 && escalations.length === 0) {
    return {
      ...EMPTY_METRICS,
      daily: buildDailySeries(windowStart, windowEnd, [], []),
    };
  }

  const created = conversations.filter((row) =>
    inWindow(parseDate(row.created_at))
  );
  const resolved = conversations.filter((row) =>
    inWindow(parseDate(row.closed_at))
  );

  // Primera respuesta humana.
  const frtValues: number[] = [];
  for (const row of conversations) {
    const created_at = parseDate(row.created_at);
    const firstReply = parseDate(row.first_human_reply_at);
    if (!created_at || !firstReply || !inWindow(created_at)) continue;
    const minutes = differenceInMinutes(firstReply, created_at);
    if (minutes >= 0) frtValues.push(minutes);
  }

  // Tiempo de resolución de los casos cerrados en el período.
  const resolutionValues: number[] = [];
  for (const row of resolved) {
    const created_at = parseDate(row.created_at);
    const closed_at = parseDate(row.closed_at);
    if (!created_at || !closed_at) continue;
    const minutes = differenceInMinutes(closed_at, created_at);
    if (minutes >= 0) resolutionValues.push(minutes / 60);
  }

  // Reaperturas: casos con cierre registrado en el período.
  const closedSample = conversations.filter((row) =>
    inWindow(parseDate(row.last_closed_at))
  );
  const reopened = closedSample.filter((row) => (row.reopen_count ?? 0) > 0);

  const escalationsInWindow = escalations.filter((row) =>
    inWindow(parseDate(row.created_at))
  );
  const escalatedConversationIds = new Set(
    escalationsInWindow
      .map((row) => row.conversation_id)
      .filter((id): id is string => Boolean(id))
  );

  const decided = escalationsInWindow.filter(
    (row) => row.status === 'accepted' || row.status === 'returned'
  );
  const returned = decided.filter((row) => row.status === 'returned');

  // Serie diaria.
  const daily = buildDailySeries(windowStart, windowEnd, created, resolved);

  // Canales.
  const channelMap = new Map<string, number>();
  for (const row of created) {
    const channel = row.channel?.trim() || 'sin canal';
    channelMap.set(channel, (channelMap.get(channel) ?? 0) + 1);
  }

  // Agentes.
  const agentMap = new Map<
    string | null,
    {
      total: number;
      resolved: number;
      open: number;
      frt: number[];
    }
  >();
  for (const row of created) {
    const key = row.assigned_agent_id ?? null;
    const entry = agentMap.get(key) ?? {
      total: 0,
      resolved: 0,
      open: 0,
      frt: [] as number[],
    };
    entry.total += 1;
    if (row.status === 'closed') entry.resolved += 1;
    if (row.status === 'open') entry.open += 1;

    const createdAt = parseDate(row.created_at);
    const firstReply = parseDate(row.first_human_reply_at);
    if (createdAt && firstReply) {
      const minutes = differenceInMinutes(firstReply, createdAt);
      if (minutes >= 0) entry.frt.push(minutes);
    }
    agentMap.set(key, entry);
  }

  // Colas.
  const queueMap = new Map<
    string,
    {
      total: number;
      pending: number;
      accepted: number;
      returned: number;
      wait: number[];
    }
  >();
  for (const row of escalationsInWindow) {
    const entry = queueMap.get(row.to_queue_id) ?? {
      total: 0,
      pending: 0,
      accepted: 0,
      returned: 0,
      wait: [] as number[],
    };
    entry.total += 1;
    if (row.status === 'pending') entry.pending += 1;
    if (row.status === 'accepted') entry.accepted += 1;
    if (row.status === 'returned') entry.returned += 1;

    const createdAt = parseDate(row.created_at);
    const acceptedAt = parseDate(row.accepted_at);
    if (createdAt && acceptedAt) {
      const minutes = differenceInMinutes(acceptedAt, createdAt);
      if (minutes >= 0) entry.wait.push(minutes);
    }
    queueMap.set(row.to_queue_id, entry);
  }

  // Motivos de cierre / tipificación.
  const issueMap = new Map<string, number>();
  for (const row of resolved) {
    const issue = (row.issue_code || row.close_reason || '').trim();
    if (!issue) continue;
    issueMap.set(issue, (issueMap.get(issue) ?? 0) + 1);
  }

  const computedBacklog = conversations.reduce(
    (acc, row) => {
      if (row.status === 'open') acc.openNow += 1;
      else if (row.status === 'pending') acc.pendingNow += 1;
      else if (row.status === 'escalated') acc.escalatedNow += 1;
      else if (row.status === 'snoozed') acc.snoozedNow += 1;
      return acc;
    },
    { openNow: 0, pendingNow: 0, escalatedNow: 0, snoozedNow: 0 }
  );

  return {
    totals: {
      created: created.length,
      resolved: resolved.length,
      ...(backlog ?? computedBacklog),
    },
    frtMinutes: average(frtValues),
    frtSample: frtValues.length,
    resolutionHours: average(resolutionValues),
    resolutionSample: resolutionValues.length,
    reopenRate: ratio(reopened.length, closedSample.length),
    reopenSample: closedSample.length,
    escalationRate: ratio(escalatedConversationIds.size, created.length),
    bounceRate: ratio(returned.length, decided.length),
    bounceSample: decided.length,
    daily,
    byChannel: Array.from(channelMap.entries())
      .map(([channel, total]) => ({ channel, total }))
      .sort((a, b) => b.total - a.total),
    byAgent: Array.from(agentMap.entries())
      .map(([agentId, entry]) => ({
        agentId,
        total: entry.total,
        resolved: entry.resolved,
        open: entry.open,
        frtMinutes: average(entry.frt),
      }))
      .sort((a, b) => b.total - a.total),
    byQueue: Array.from(queueMap.entries())
      .map(([queueId, entry]) => ({
        queueId,
        total: entry.total,
        pending: entry.pending,
        accepted: entry.accepted,
        returned: entry.returned,
        waitMinutes: average(entry.wait),
      }))
      .sort((a, b) => b.total - a.total),
    byIssue: Array.from(issueMap.entries())
      .map(([issue, total]) => ({ issue, total }))
      .sort((a, b) => b.total - a.total)
      .slice(0, 8),
  };
}

function buildDailySeries(
  from: Date,
  to: Date,
  created: AtcConversationMetricRow[],
  resolved: AtcConversationMetricRow[]
): { day: string; created: number; resolved: number }[] {
  const days = eachDayOfInterval({ start: from, end: to });
  const createdByDay = new Map<string, number>();
  const resolvedByDay = new Map<string, number>();

  for (const row of created) {
    const date = parseDate(row.created_at);
    if (!date) continue;
    const key = format(date, 'yyyy-MM-dd');
    createdByDay.set(key, (createdByDay.get(key) ?? 0) + 1);
  }
  for (const row of resolved) {
    const date = parseDate(row.closed_at);
    if (!date) continue;
    const key = format(date, 'yyyy-MM-dd');
    resolvedByDay.set(key, (resolvedByDay.get(key) ?? 0) + 1);
  }

  return days.map((day) => {
    const key = format(day, 'yyyy-MM-dd');
    return {
      day: format(day, 'dd/MM'),
      created: createdByDay.get(key) ?? 0,
      resolved: resolvedByDay.get(key) ?? 0,
    };
  });
}

/** "12 min", "2 h 05 min", "—" cuando no hay muestra. */
export function formatAtcMinutes(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  const rounded = Math.round(value);
  if (rounded < 60) return `${rounded} min`;
  const hours = Math.floor(rounded / 60);
  const minutes = rounded % 60;
  return minutes === 0 ? `${hours} h` : `${hours} h ${minutes} min`;
}

export function formatAtcHours(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  if (value < 1) return `${Math.round(value * 60)} min`;
  if (value < 24) return `${value.toFixed(1)} h`;
  return `${(value / 24).toFixed(1)} d`;
}

export function formatAtcPercent(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  return `${(value * 100).toFixed(1)} %`;
}

/** Etiqueta legible para el canal. */
export function atcChannelLabel(channel: string | null): string {
  const value = (channel ?? '').trim().toLowerCase();
  if (value === 'whatsapp') return 'WhatsApp';
  if (value === 'webchat' || value === 'web') return 'Webchat';
  if (value === 'instagram') return 'Instagram';
  if (value === 'facebook' || value === 'messenger') return 'Messenger';
  if (value === 'email') return 'Correo';
  if (value === 'sms') return 'SMS';
  return channel?.trim() || 'Sin canal';
}
