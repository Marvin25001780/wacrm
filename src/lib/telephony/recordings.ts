// ============================================================
// Grabaciones de llamadas: resultado de Egress y persistencia.
//
// El webhook `egress_ended` es el camino normal, pero si LiveKit no
// lo entrega (o lo entrega sin `roomName`) la grabación existe en el
// bucket y la fila se queda en «Sin grabación». Este módulo concentra
// la lectura del resultado y permite reconciliar bajo demanda con
// `listEgress` desde el historial o al colgar.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';
import { EgressClient, EgressStatus, type EgressInfo } from 'livekit-server-sdk';

import type { CallSession, CallSessionStatus, CallTranscriptStatus } from '@/types';
import { isTerminalCallStatus } from './calls';
import { recordingUrlFromEgress, telephonyEnv, type TelephonyEnv } from './env';
import { livekitHttpHost } from './livekit';
import { transcribeCallRecording } from './transcribe-call';

export interface EgressFileLike {
  filename?: string | null;
  location?: string | null;
}

/** Forma mínima de un EgressInfo (sirve el del webhook y el de la API). */
export interface EgressLike {
  status?: number | null;
  error?: string | null;
  fileResults?: ReadonlyArray<EgressFileLike | null | undefined> | null;
}

export interface ResolvedRecording {
  state: 'pending' | 'ready' | 'failed';
  url: string | null;
  error: string | null;
}

function firstFile(info: EgressLike): EgressFileLike | null {
  const files = (info.fileResults ?? []).filter(
    (file): file is EgressFileLike => Boolean(file)
  );
  return (
    files.find((file) => Boolean(file.filename || file.location)) ??
    files[0] ??
    null
  );
}

/**
 * Interpreta un EgressInfo. `pending` mientras LiveKit sigue
 * grabando; `ready` solo con una URL descargable; `failed` si Egress
 * terminó mal o sin archivo.
 */
export function resolveRecordingOutcome(
  info: EgressLike,
  env: TelephonyEnv = telephonyEnv()
): ResolvedRecording {
  const status = typeof info.status === 'number' ? info.status : null;
  if (
    status !== null &&
    status >= EgressStatus.EGRESS_STARTING &&
    status <= EgressStatus.EGRESS_ENDING
  ) {
    return { state: 'pending', url: null, error: null };
  }

  const error = info.error?.trim() || null;
  const failedStatus =
    status === EgressStatus.EGRESS_FAILED ||
    status === EgressStatus.EGRESS_ABORTED ||
    status === EgressStatus.EGRESS_LIMIT_REACHED;
  if (error || failedStatus) {
    return {
      state: 'failed',
      url: null,
      error: error ?? 'Egress no pudo completar la grabación.',
    };
  }

  const file = firstFile(info);
  const url = file
    ? recordingUrlFromEgress(
        file.location,
        env.recordingsPublicBaseUrl,
        file.filename
      )
    : null;
  if (!url) {
    return {
      state: 'failed',
      url: null,
      error: 'Egress terminó sin una grabación descargable.',
    };
  }
  return { state: 'ready', url, error: null };
}

export interface RecordingCallRow {
  id: string;
  account_id: string;
  recording_egress_id?: string | null;
  recording_url: string | null;
  transcript_status: CallTranscriptStatus;
}

export interface RecordingPatch {
  recording_url: string | null;
  transcript_status: CallTranscriptStatus;
}

export interface RecordOutcomeResult {
  outcome: ResolvedRecording;
  updated: boolean;
  patch: RecordingPatch | null;
}

async function insertCallEvent(
  db: SupabaseClient,
  call: Pick<RecordingCallRow, 'id' | 'account_id'>,
  type: 'recording_ready' | 'recording_failed',
  payload: Record<string, unknown>
): Promise<void> {
  const { error } = await db.from('call_events').insert({
    account_id: call.account_id,
    call_id: call.id,
    type,
    payload,
  });
  if (error) {
    console.warn('[telephony] no se pudo registrar el evento de grabación:', error);
  }
}

/**
 * Persiste un resultado de Egress ya terminado. Idempotente: repetir
 * el webhook con la misma URL o el mismo fallo no duplica eventos ni
 * pisa una transcripción en curso o terminada.
 */
export async function recordEgressOutcome(
  db: SupabaseClient,
  call: RecordingCallRow,
  info: EgressLike & { egressId?: string | null },
  env: TelephonyEnv = telephonyEnv()
): Promise<RecordOutcomeResult> {
  const outcome = resolveRecordingOutcome(info, env);
  if (outcome.state === 'pending') {
    return { outcome, updated: false, patch: null };
  }

  const file = firstFile(info);
  const egressId = info.egressId ?? call.recording_egress_id ?? null;
  const keepStatus =
    call.transcript_status === 'done' || call.transcript_status === 'processing';

  if (outcome.state === 'ready') {
    const url = outcome.url!;
    if (call.recording_url === url) {
      return { outcome, updated: false, patch: null };
    }
    const patch: RecordingPatch = {
      recording_url: url,
      transcript_status: keepStatus ? call.transcript_status : 'pending',
    };
    const { error } = await db
      .from('call_sessions')
      .update(patch)
      .eq('id', call.id);
    if (error) throw error;
    await insertCallEvent(db, call, 'recording_ready', {
      egress_id: egressId,
      filename: file?.filename ?? null,
      location: file?.location ?? null,
      error: null,
    });
    return { outcome, updated: true, patch };
  }

  // Fallo de grabación: no se borra una URL válida ya guardada.
  if (call.recording_url) {
    return { outcome, updated: false, patch: null };
  }
  const { data: existingFailure } = await db
    .from('call_events')
    .select('id')
    .eq('call_id', call.id)
    .eq('type', 'recording_failed')
    .limit(1)
    .maybeSingle();
  if (existingFailure) {
    return { outcome, updated: false, patch: null };
  }
  const patch: RecordingPatch = {
    recording_url: null,
    transcript_status: keepStatus ? call.transcript_status : 'none',
  };
  const { error } = await db
    .from('call_sessions')
    .update(patch)
    .eq('id', call.id);
  if (error) throw error;
  await insertCallEvent(db, call, 'recording_failed', {
    egress_id: egressId,
    filename: file?.filename ?? null,
    location: file?.location ?? null,
    error: outcome.error ?? info.error ?? null,
  });
  return { outcome, updated: true, patch };
}

/**
 * Ventana para reconciliar con Egress. LiveKit Cloud no conserva la
 * información de un Egress indefinidamente (`object cannot be found`
 * pasados unos días), así que solo se consultan llamadas recientes.
 */
export const RECORDING_RECONCILE_WINDOW_MS = 24 * 60 * 60 * 1000;

export function canReconcileRecording(
  call: {
    recording_url: string | null;
    recording_egress_id: string | null;
    status: CallSessionStatus;
    ended_at: string | null;
  },
  now: number = Date.now()
): boolean {
  if (call.recording_url || !call.recording_egress_id) return false;
  if (!isTerminalCallStatus(call.status)) return false;
  if (!call.ended_at) return false;
  const endedAt = new Date(call.ended_at).getTime();
  if (Number.isNaN(endedAt)) return false;
  return now - endedAt <= RECORDING_RECONCILE_WINDOW_MS;
}

export interface ReconcileResult {
  outcome: ResolvedRecording | null;
  updated: boolean;
  patch: RecordingPatch | null;
}

/**
 * Consulta Egress por `egressId` y, si la grabación ya terminó,
 * actualiza la sesión. Se usa como red de seguridad cuando el webhook
 * no llegó; nunca lanza para no tumbar el historial.
 */
export async function reconcileCallRecording(
  db: SupabaseClient,
  call: Pick<
    CallSession,
    'id' | 'account_id' | 'recording_egress_id' | 'recording_url' | 'transcript_status'
  >,
  options: { env?: TelephonyEnv } = {}
): Promise<ReconcileResult> {
  if (!call.recording_egress_id || call.recording_url) {
    return { outcome: null, updated: false, patch: null };
  }
  const env = options.env ?? telephonyEnv();
  if (!env.url || !env.apiKey || !env.apiSecret) {
    return { outcome: null, updated: false, patch: null };
  }

  let info: EgressInfo | undefined;
  try {
    const client = new EgressClient(
      livekitHttpHost(env.url),
      env.apiKey,
      env.apiSecret
    );
    const list = await client.listEgress({ egressId: call.recording_egress_id });
    info =
      list.find((item) => item.egressId === call.recording_egress_id) ?? list[0];
  } catch (err) {
    console.warn(
      '[telephony] no se pudo consultar Egress:',
      call.recording_egress_id,
      err
    );
    return { outcome: null, updated: false, patch: null };
  }
  if (!info) return { outcome: null, updated: false, patch: null };

  try {
    const result = await recordEgressOutcome(db, call, info, env);
    return {
      outcome: result.outcome,
      updated: result.updated,
      patch: result.patch,
    };
  } catch (err) {
    console.error('[telephony] no se pudo guardar la grabación reconciliada:', err);
    return { outcome: null, updated: false, patch: null };
  }
}

/** ¿El negocio pidió transcribir sus grabaciones? (sin fila = sí). */
export async function accountTranscribesCalls(
  db: SupabaseClient,
  accountId: string
): Promise<boolean> {
  const { data, error } = await db
    .from('telephony_config')
    .select('transcription_enabled')
    .eq('account_id', accountId)
    .maybeSingle();
  if (error) return false;
  const row = data as { transcription_enabled?: boolean } | null;
  return row?.transcription_enabled ?? true;
}

/**
 * Transcripción automática tras una grabación lista. Best-effort:
 * registra el fallo y no lanza.
 */
export async function autoTranscribeCall(
  db: SupabaseClient,
  callId: string
): Promise<void> {
  try {
    const { data, error } = await db
      .from('call_sessions')
      .select('*')
      .eq('id', callId)
      .maybeSingle();
    if (error || !data) return;
    const call = data as CallSession;
    if (!call.recording_url) return;
    if (!(await accountTranscribesCalls(db, call.account_id))) return;
    const outcome = await transcribeCallRecording(db, call, {
      source: 'automatic',
    });
    if (outcome.error) {
      console.warn('[telephony] transcripción automática falló:', outcome.error);
    }
  } catch (err) {
    console.error('[telephony] transcripción automática:', err);
  }
}
