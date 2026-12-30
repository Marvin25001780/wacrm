import { NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';

import { requireRole, toErrorResponse } from '@/lib/auth/account';
import {
  DEFAULT_ATC_SUPERVISION_THRESHOLDS,
  parseAtcThresholds,
  type AtcSupervisionResponse,
  type AtcSupervisionThresholds,
  type SupervisionAgentInput,
} from '@/lib/atc/supervision';
import { derivePresence } from '@/lib/presence';
import {
  loadMemberPresence,
  loadTelephonyRoster,
} from '@/lib/telephony/roster';
import type { AgentStatus } from '@/types';

const AGENT_STATUSES = new Set<AgentStatus>([
  'available',
  'busy',
  'wrap_up',
  'break',
]);

/** Días de bitácora que se leen para saber desde cuándo está en su estado. */
const STATUS_LOOKBACK_DAYS = 7;
const STATUS_LOG_LIMIT = 5_000;
const DAY_MS = 24 * 60 * 60 * 1000;
const OPEN_CONVERSATION_STATUSES = ['open', 'pending', 'escalated'];

interface SettingsRow {
  dead_time_minutes: number;
  bathroom_minutes: number;
  break_minutes: number;
  lunch_minutes: number;
  connection_minutes: number;
}

interface StatusLogRow {
  user_id: string;
  status: AgentStatus;
  reason: string | null;
  changed_at: string;
}

interface SessionRow {
  user_id: string;
  created_at: string;
  device_label: string | null;
  ip: string | null;
}

function isMissingRelation(error: { code?: string } | null): boolean {
  return (
    error?.code === '42P01' ||
    error?.code === 'PGRST205' ||
    error?.code === '42703'
  );
}

function thresholdsFromRow(row: SettingsRow): AtcSupervisionThresholds {
  const parsed = parseAtcThresholds({
    deadTimeMinutes: row.dead_time_minutes,
    bathroomMinutes: row.bathroom_minutes,
    breakMinutes: row.break_minutes,
    lunchMinutes: row.lunch_minutes,
    connectionMinutes: row.connection_minutes,
  });
  return parsed.thresholds;
}

/**
 * GET /api/atc/supervision — panel en vivo (supervisor+).
 *
 * Devuelve los umbrales del negocio y el estado real de cada miembro
 * operativo: presencia, estado, desde cuándo, llamada activa,
 * conversaciones abiertas asignadas y sesión iniciada. Los tiempos y
 * las alertas se calculan en el cliente con `computeAtcSupervision`
 * para que los cronómetros avancen cada segundo sin recalcular en el
 * servidor; aquí solo se entregan marcas de tiempo verificadas.
 */
export async function GET() {
  try {
    const ctx = await requireRole('supervisor');
    const now = Date.now();

    const [
      settingsRes,
      roster,
      presence,
      liveCalls,
      latestStatuses,
      openConversations,
      activeSessions,
    ] = await Promise.all([
      ctx.supabase
        .from('atc_supervision_settings')
        .select(
          'dead_time_minutes, bathroom_minutes, break_minutes, lunch_minutes, connection_minutes'
        )
        .eq('account_id', ctx.accountId)
        .maybeSingle<SettingsRow>(),
      loadTelephonyRoster(ctx.supabase, ctx.accountId),
      loadMemberPresence(ctx.supabase, ctx.accountId),
      loadActiveCalls(ctx.supabase, ctx.accountId),
      loadLatestStatuses(ctx.supabase, ctx.accountId, now),
      loadOpenConversationCounts(ctx.supabase, ctx.accountId),
      loadActiveSessions(ctx.supabase, ctx.accountId),
    ]);

    const settingsMissing = Boolean(settingsRes.error);
    if (settingsRes.error && !isMissingRelation(settingsRes.error)) {
      console.error(
        '[atc/supervision GET] settings error:',
        settingsRes.error.message
      );
      return NextResponse.json(
        { error: 'No se pudieron cargar los umbrales de supervisión.' },
        { status: 500 }
      );
    }

    if (!roster) {
      return NextResponse.json(
        { error: 'No se pudo cargar el equipo del negocio.' },
        { status: 500 }
      );
    }

    const thresholds = settingsRes.data
      ? thresholdsFromRow(settingsRes.data)
      : DEFAULT_ATC_SUPERVISION_THRESHOLDS;

    const presenceByUser = new Map(
      presence.map((row) => [row.user_id, row])
    );
    const callByUser = liveCalls.byUser;
    const sessionByUser = new Map<string, SessionRow>();
    for (const row of activeSessions.rows) {
      if (!sessionByUser.has(row.user_id)) sessionByUser.set(row.user_id, row);
    }

    const liveCallsMissing = liveCalls.missing;

    const agents: SupervisionAgentInput[] = roster
      .filter((member) => member.role !== 'viewer' && member.role !== 'seller')
      .map((member) => {
        const presenceRow = presenceByUser.get(member.user_id);
        const stored = presenceRow?.status;
        const rawStatus = presenceRow?.agent_status;
        const agentStatus: AgentStatus =
          rawStatus && AGENT_STATUSES.has(rawStatus) ? rawStatus : 'available';
        const logged = latestStatuses.byUser.get(member.user_id);
        // Solo se usa el cambio de bitácora si corresponde al estado
        // actual; si no, el tiempo en estado se desconoce.
        const statusMatches = Boolean(logged && logged.status === agentStatus);
        const session = sessionByUser.get(member.user_id);
        const call = callByUser.get(member.user_id) ?? null;

        return {
          user_id: member.user_id,
          name: member.name,
          role: member.role,
          presence: derivePresence(stored, presenceRow?.last_seen_at, now),
          agent_status: agentStatus,
          status_changed_at: statusMatches ? logged!.changed_at : null,
          status_reason: statusMatches ? logged!.reason : null,
          active_call: call,
          open_conversations:
            openConversations.counts.get(member.user_id) ?? 0,
          connected_at: session?.created_at ?? null,
          device_label: session?.device_label ?? null,
          ip: session?.ip ?? null,
          last_seen_at: presenceRow?.last_seen_at ?? null,
        };
      });

    const payload: AtcSupervisionResponse = {
      thresholds,
      agents,
      updated_at: new Date(now).toISOString(),
      migrationMissing: settingsMissing || activeSessions.missing,
      statusLogMissing: latestStatuses.missing || liveCallsMissing,
    };
    return NextResponse.json(payload);
  } catch (err) {
    return toErrorResponse(err);
  }
}

/**
 * PATCH /api/atc/supervision — guarda los umbrales (supervisor+).
 * Body: { deadTimeMinutes, bathroomMinutes, breakMinutes, lunchMinutes, connectionMinutes }.
 */
export async function PATCH(request: Request) {
  try {
    const ctx = await requireRole('supervisor');
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json(
        { error: 'El cuerpo debe incluir los umbrales en minutos.' },
        { status: 400 }
      );
    }

    const parsed = parseAtcThresholds(body);
    if (parsed.errors.length > 0) {
      return NextResponse.json(
        { error: parsed.errors.join(' ') },
        { status: 400 }
      );
    }

    const now = new Date().toISOString();
    const { error } = await ctx.supabase
      .from('atc_supervision_settings')
      .upsert(
        {
          account_id: ctx.accountId,
          dead_time_minutes: parsed.thresholds.deadTimeMinutes,
          bathroom_minutes: parsed.thresholds.bathroomMinutes,
          break_minutes: parsed.thresholds.breakMinutes,
          lunch_minutes: parsed.thresholds.lunchMinutes,
          connection_minutes: parsed.thresholds.connectionMinutes,
          updated_at: now,
          updated_by: ctx.userId,
        },
        { onConflict: 'account_id' }
      );

    if (error) {
      if (isMissingRelation(error)) {
        return NextResponse.json(
          {
            error:
              'Falta aplicar la migración 161_atc_supervision.sql para guardar los umbrales.',
          },
          { status: 503 }
        );
      }
      console.error('[atc/supervision PATCH] error:', error.message);
      return NextResponse.json(
        { error: 'No se pudieron guardar los umbrales.' },
        { status: 500 }
      );
    }

    return NextResponse.json({
      thresholds: parsed.thresholds,
      updated_at: now,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

/** Llamadas sonando o activas asignadas a un agente. */
async function loadActiveCalls(
  db: SupabaseClient,
  accountId: string
): Promise<{
  byUser: Map<string, NonNullable<SupervisionAgentInput['active_call']>>;
  missing: boolean;
}> {
  const result = await db
    .from('call_sessions')
    .select('id, agent_user_id, direction, from_number, to_number, status, started_at, answered_at')
    .eq('account_id', accountId)
    .in('status', ['ringing', 'active'])
    .not('agent_user_id', 'is', null)
    .order('started_at', { ascending: false })
    .limit(200);

  if (result.error) {
    if (isMissingRelation(result.error)) {
      return { byUser: new Map(), missing: true };
    }
    throw result.error;
  }

  const byUser = new Map<
    string,
    NonNullable<SupervisionAgentInput['active_call']>
  >();
  for (const row of (result.data ?? []) as {
    id: string;
    agent_user_id: string;
    direction: string | null;
    from_number: string | null;
    to_number: string | null;
    status: string;
    started_at: string;
    answered_at: string | null;
  }[]) {
    // Un agente puede tener una sola llamada activa; si hubiera más de
    // una fila por datos viejos, se conserva la más reciente.
    if (byUser.has(row.agent_user_id)) continue;
    byUser.set(row.agent_user_id, {
      id: row.id,
      number:
        row.direction === 'inbound' ? row.from_number : row.to_number,
      started_at: row.started_at,
      answered_at: row.answered_at,
    });
  }
  return { byUser, missing: false };
}

/** Conversaciones abiertas/pendientes/escaladas por agente asignado. */
async function loadOpenConversationCounts(
  db: SupabaseClient,
  accountId: string
): Promise<{
  counts: Map<string, number>;
  missing: boolean;
}> {
  const result = await db
    .from('conversations')
    .select('assigned_agent_id')
    .eq('account_id', accountId)
    .in('status', OPEN_CONVERSATION_STATUSES)
    .not('assigned_agent_id', 'is', null)
    .limit(5_000);

  if (result.error) {
    if (isMissingRelation(result.error)) {
      return { counts: new Map(), missing: true };
    }
    console.warn(
      '[atc/supervision GET] conversations error:',
      result.error.message
    );
    return { counts: new Map(), missing: true };
  }

  const counts = new Map<string, number>();
  for (const row of (result.data ?? []) as {
    assigned_agent_id: string | null;
  }[]) {
    if (!row.assigned_agent_id) continue;
    counts.set(
      row.assigned_agent_id,
      (counts.get(row.assigned_agent_id) ?? 0) + 1
    );
  }
  return { counts, missing: false };
}

/** Último cambio de estado por agente dentro de la ventana reciente. */
async function loadLatestStatuses(
  db: SupabaseClient,
  accountId: string,
  now: number
): Promise<{
  byUser: Map<string, { status: AgentStatus; changed_at: string; reason: string | null }>;
  missing: boolean;
}> {
  const since = new Date(now - STATUS_LOOKBACK_DAYS * DAY_MS).toISOString();
  const result = await db
    .from('agent_status_log')
    .select('user_id, status, reason, changed_at')
    .eq('account_id', accountId)
    .gte('changed_at', since)
    .order('changed_at', { ascending: false })
    .limit(STATUS_LOG_LIMIT);

  if (result.error) {
    if (isMissingRelation(result.error)) {
      return { byUser: new Map(), missing: true };
    }
    throw result.error;
  }

  const byUser = new Map<
    string,
    { status: AgentStatus; changed_at: string; reason: string | null }
  >();
  for (const row of (result.data ?? []) as StatusLogRow[]) {
    if (byUser.has(row.user_id)) continue;
    if (!AGENT_STATUSES.has(row.status)) continue;
    byUser.set(row.user_id, {
      status: row.status,
      changed_at: row.changed_at,
      reason: row.reason,
    });
  }
  return { byUser, missing: false };
}

/** Sesiones activas del negocio (para hora de inicio, dispositivo e IP). */
async function loadActiveSessions(
  db: SupabaseClient,
  accountId: string
): Promise<{ rows: SessionRow[]; missing: boolean }> {
  const result = await db
    .from('user_sessions')
    .select('user_id, created_at, device_label, ip')
    .eq('account_id', accountId)
    .is('revoked_at', null)
    .order('created_at', { ascending: false })
    .limit(500);

  if (result.error) {
    if (isMissingRelation(result.error)) {
      return { rows: [], missing: true };
    }
    console.warn(
      '[atc/supervision GET] sessions error:',
      result.error.message
    );
    return { rows: [], missing: true };
  }

  return {
    rows: (result.data ?? []) as SessionRow[],
    missing: false,
  };
}
