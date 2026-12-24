// ============================================================
// Outbound webhook delivery.
//
// `dispatchWebhookEvent` finds the account's active endpoints
// subscribed to an event, signs one JSON payload, and records one
// `webhook_deliveries` row per endpoint before attempting the first
// delivery. The first attempt still runs inside `after()`, but a
// failure no longer disappears: the row stays `pending` with
// `next_attempt_at` and the cron `/api/webhooks/cron` retries it with
// growing backoff (1, 5, 15 y 60 min; 5 attempts total).
//
// Delivery semantics:
//   - Each attempt is a single POST with a short timeout; redirects
//     are not followed and private targets are refused (SSRF guard).
//   - The envelope (with its dedupe `id`) is stored in the delivery
//     row so every retry sends the same event id.
//   - A success clears the endpoint failure streak and stamps
//     `last_delivery_at`. A failure bumps `failure_count` via the
//     atomic RPC; after MAX_CONSECUTIVE_FAILURES the endpoint is
//     auto-disabled and pending deliveries fail permanently.
//   - If migration 162 is not applied yet, delivery falls back to the
//     previous single-attempt behavior so events are not lost.
// ============================================================

import { randomUUID } from 'node:crypto';

import type { SupabaseClient } from '@supabase/supabase-js';

import { decrypt } from '@/lib/whatsapp/encryption';
import { buildSignatureHeader } from '@/lib/webhooks/sign';
import { isDeliverableUrl } from '@/lib/webhooks/ssrf';
import type { WebhookEvent } from '@/lib/webhooks/events';

/** Per-endpoint HTTP timeout. Kept short — this runs in `after()`. */
export const DELIVERY_TIMEOUT_MS = 5000;

/** Auto-disable an endpoint after this many consecutive failures. */
export const MAX_CONSECUTIVE_FAILURES = 15;

/** Intentos totales por entrega antes de darla por fallida. */
export const MAX_DELIVERY_ATTEMPTS = 5;

/** Esperas (segundos) tras cada intento fallido 1..4. */
export const RETRY_BACKOFF_SECONDS = [60, 300, 900, 3600] as const;

/**
 * Si el intento inmediato no alcanza a registrar su resultado (caída
 * del proceso), el cron recoge la fila pasado este margen.
 */
export const INITIAL_LEASE_SECONDS = 5 * 60;

export const DELIVERY_ERROR_MAX_LENGTH = 500;

export type WebhookDeliveryStatus = 'pending' | 'success' | 'failed';

export interface WebhookEndpointDeliveryRow {
  id: string;
  url: string;
  secret: string;
  is_active?: boolean;
}

export interface WebhookDeliveryRecord {
  id: string;
  account_id: string;
  endpoint_id: string | null;
  endpoint_url: string;
  event: string;
  payload: unknown;
  status: WebhookDeliveryStatus;
  attempt_count: number;
  max_attempts: number;
}

export interface DeliveryAttemptResult {
  delivery_id: string;
  status: WebhookDeliveryStatus;
  ok: boolean;
  status_code: number | null;
  attempt_count: number;
  next_attempt_at: string | null;
  error: string | null;
}

/**
 * Espera antes del próximo intento tras `attemptsMade` intentos.
 * Devuelve `null` cuando ya se agotaron los intentos permitidos.
 */
export function retryDelaySeconds(
  attemptsMade: number,
  maxAttempts: number = MAX_DELIVERY_ATTEMPTS
): number | null {
  if (attemptsMade >= maxAttempts) return null;
  const index = Math.min(
    Math.max(attemptsMade - 1, 0),
    RETRY_BACKOFF_SECONDS.length - 1
  );
  return RETRY_BACKOFF_SECONDS[index];
}

function isMissingDeliverySchema(error: { code?: string } | null): boolean {
  return (
    error?.code === '42P01' ||
    error?.code === 'PGRST205' ||
    error?.code === '42703' ||
    error?.code === 'PGRST202'
  );
}

interface EndpointRow {
  id: string;
  url: string;
  secret: string;
}

interface PostResult {
  ok: boolean;
  status: number | null;
  error: string | null;
}

async function buildSignedRequest(
  url: string,
  payload: string,
  secret: string,
  event: string,
  endpointId: string,
  timeoutMs: number
): Promise<PostResult> {
  try {
    const tsSeconds = Math.floor(Date.now() / 1000);
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Wacrm-Event': event,
        'X-Wacrm-Webhook-Id': endpointId,
        'X-Wacrm-Signature': buildSignatureHeader(payload, secret, tsSeconds),
      },
      body: payload,
      // Do NOT follow redirects — a public URL could 3xx-bounce to an
      // internal address, bypassing the SSRF check above. A 3xx is a
      // misconfiguration; treat it as a failure.
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        error: `endpoint responded ${res.status}`,
      };
    }
    return { ok: true, status: res.status, error: null };
  } catch (err) {
    return {
      ok: false,
      status: null,
      error: err instanceof Error ? err.message : 'network error',
    };
  }
}

async function recordFailure(
  db: SupabaseClient,
  row: { id: string }
): Promise<void> {
  // Atomic increment (+ auto-disable at the threshold) via a SQL
  // function — a read-modify-write here would lose increments when two
  // deliveries to the same endpoint run concurrently (e.g.
  // conversation.created + message.received for one inbound message),
  // so a dead endpoint might never reach the disable threshold.
  const { error } = await db.rpc('record_webhook_failure', {
    endpoint_id: row.id,
    max_failures: MAX_CONSECUTIVE_FAILURES,
  });
  if (error) {
    console.error('[webhooks] record_webhook_failure failed for', row.id, error);
  }
}

async function updateDeliveryRow(
  db: SupabaseClient,
  id: string,
  patch: Record<string, unknown>
): Promise<void> {
  const { error } = await db
    .from('webhook_deliveries')
    .update(patch)
    .eq('id', id);
  if (error) {
    console.error('[webhooks] delivery update failed for', id, error);
  }
}

/**
 * Intent logo de una entrega registrada.
 *
 * Actualiza la fila (`success`, `pending` para reintento o `failed`
 * definitivo), el contador del endpoint y devuelve el resultado. No
 * lanza: los errores de red o de destino quedan en `last_error`.
 */
export async function attemptWebhookDelivery(
  db: SupabaseClient,
  delivery: WebhookDeliveryRecord,
  endpoint: WebhookEndpointDeliveryRow | null,
  nowMs: number = Date.now()
): Promise<DeliveryAttemptResult> {
  const nowIso = new Date(nowMs).toISOString();
  const previousAttempts = delivery.attempt_count ?? 0;

  const failPermanently = async (
    message: string,
    statusCode: number | null = null
  ): Promise<DeliveryAttemptResult> => {
    await updateDeliveryRow(db, delivery.id, {
      status: 'failed',
      last_attempt_at: nowIso,
      next_attempt_at: null,
      last_status_code: statusCode,
      last_error: message.slice(0, DELIVERY_ERROR_MAX_LENGTH),
      updated_at: nowIso,
    });
    return {
      delivery_id: delivery.id,
      status: 'failed',
      ok: false,
      status_code: statusCode,
      attempt_count: previousAttempts,
      next_attempt_at: null,
      error: message,
    };
  };

  if (!delivery.endpoint_id || !endpoint) {
    return failPermanently('El endpoint ya no existe.');
  }
  if (endpoint.is_active === false) {
    return failPermanently('El endpoint está desactivado.');
  }

  // SSRF guard: refuse to POST to a host that resolves to a private /
  // loopback / link-local address. Counts as a failure so a
  // misconfigured internal URL surfaces and eventually auto-disables.
  if (!(await isDeliverableUrl(endpoint.url))) {
    console.warn('[webhooks] refusing non-public delivery target for', endpoint.id);
    await recordFailure(db, endpoint);
    return failPermanently('La URL destino no es pública (bloqueada por seguridad).');
  }

  let secret: string;
  try {
    secret = decrypt(endpoint.secret);
  } catch (err) {
    // A row whose secret can't be decrypted can never produce a valid
    // signature — count it as a failure so it eventually auto-disables.
    console.error('[webhooks] secret decrypt failed for', endpoint.id, err);
    await recordFailure(db, endpoint);
    return failPermanently('No se pudo descifrar el secreto del endpoint.');
  }

  const attempts = previousAttempts + 1;
  const payloadString = JSON.stringify(delivery.payload);
  const result = await buildSignedRequest(
    endpoint.url,
    payloadString,
    secret,
    delivery.event,
    endpoint.id,
    DELIVERY_TIMEOUT_MS
  );

  if (result.ok) {
    const patch = {
      status: 'success',
      attempt_count: attempts,
      last_attempt_at: nowIso,
      next_attempt_at: null,
      last_status_code: result.status,
      last_error: null,
      delivered_at: nowIso,
      updated_at: nowIso,
    };
    await updateDeliveryRow(db, delivery.id, patch);
    // Success: clear the failure streak.
    const { error: endpointError } = await db
      .from('webhook_endpoints')
      .update({ failure_count: 0, last_delivery_at: nowIso })
      .eq('id', endpoint.id);
    if (endpointError) {
      console.error(
        '[webhooks] endpoint success stamp failed for',
        endpoint.id,
        endpointError
      );
    }
    return {
      delivery_id: delivery.id,
      status: 'success',
      ok: true,
      status_code: result.status,
      attempt_count: attempts,
      next_attempt_at: null,
      error: null,
    };
  }

  const message = result.error ?? 'Error de entrega';
  const delay = retryDelaySeconds(
    attempts,
    delivery.max_attempts || MAX_DELIVERY_ATTEMPTS
  );
  const status: WebhookDeliveryStatus = delay === null ? 'failed' : 'pending';
  const nextAttemptAt =
    delay === null ? null : new Date(nowMs + delay * 1000).toISOString();

  await updateDeliveryRow(db, delivery.id, {
    status,
    attempt_count: attempts,
    last_attempt_at: nowIso,
    next_attempt_at: nextAttemptAt,
    last_status_code: result.status,
    last_error: message.slice(0, DELIVERY_ERROR_MAX_LENGTH),
    updated_at: nowIso,
  });
  await recordFailure(db, endpoint);
  console.warn(
    `[webhooks] delivery ${delivery.id} to ${endpoint.id} failed (attempt ${attempts}):`,
    message
  );
  return {
    delivery_id: delivery.id,
    status,
    ok: false,
    status_code: result.status,
    attempt_count: attempts,
    next_attempt_at: nextAttemptAt,
    error: message,
  };
}

interface CreateDeliveryParams {
  account_id: string;
  endpoint_id: string;
  endpoint_url: string;
  event: WebhookEvent;
  payload: unknown;
}

/**
 * Crea la fila de entrega. Devuelve su id o `null` si la tabla de la
 * migración 162 no existe / falla (el llamador cae al envío simple).
 */
async function createDeliveryRow(
  db: SupabaseClient,
  params: CreateDeliveryParams
): Promise<string | null> {
  const nextAttemptAt = new Date(
    Date.now() + INITIAL_LEASE_SECONDS * 1000
  ).toISOString();
  const { data, error } = await db
    .from('webhook_deliveries')
    .insert({
      account_id: params.account_id,
      endpoint_id: params.endpoint_id,
      endpoint_url: params.endpoint_url,
      event: params.event,
      payload: params.payload,
      status: 'pending',
      attempt_count: 0,
      max_attempts: MAX_DELIVERY_ATTEMPTS,
      next_attempt_at: nextAttemptAt,
    })
    .select('id')
    .single<{ id: string }>();

  if (error) {
    if (isMissingDeliverySchema(error)) return null;
    console.error('[webhooks] no se pudo registrar la entrega:', error.message);
    return null;
  }
  return data?.id ?? null;
}

/**
 * Deliver `event` (+ `data`) to every active endpoint of `accountId`
 * subscribed to it. Never throws.
 */
export async function dispatchWebhookEvent(
  db: SupabaseClient,
  accountId: string,
  event: WebhookEvent,
  data: unknown
): Promise<void> {
  try {
    const { data: rows, error } = await db
      .from('webhook_endpoints')
      .select('id, url, secret')
      .eq('account_id', accountId)
      .eq('is_active', true)
      .contains('events', [event]);

    if (error || !rows || rows.length === 0) return;

    // Sign the exact bytes we send so a receiver can recompute the
    // HMAC over the raw request body. `id` is a per-delivery uuid the
    // receiver can dedupe on (deliveries are at-least-once and may
    // repeat / arrive out of order).
    const occurredAt = new Date().toISOString();
    const tsSeconds = Math.floor(Date.now() / 1000);

    await Promise.allSettled(
      (rows as EndpointRow[]).map(async (row) => {
        const envelope = {
          id: randomUUID(),
          event,
          occurred_at: occurredAt,
          account_id: accountId,
          data,
        };
        const payloadString = JSON.stringify(envelope);
        const deliveryId = await createDeliveryRow(db, {
          account_id: accountId,
          endpoint_id: row.id,
          endpoint_url: row.url,
          event,
          payload: envelope,
        });
        if (!deliveryId) {
          // Migración 162 ausente o error al registrar: un solo intento
          // inmediato, como antes.
          await deliverLegacy(db, row, event, payloadString, tsSeconds);
          return;
        }
        await attemptWebhookDelivery(
          db,
          {
            id: deliveryId,
            account_id: accountId,
            endpoint_id: row.id,
            endpoint_url: row.url,
            event,
            payload: envelope,
            status: 'pending',
            attempt_count: 0,
            max_attempts: MAX_DELIVERY_ATTEMPTS,
          },
          { id: row.id, url: row.url, secret: row.secret, is_active: true }
        );
      })
    );
  } catch (err) {
    // Never let a delivery problem bubble into the webhook response.
    console.error('[webhooks] dispatch failed:', err);
  }
}

/** Envío simple anterior a la 162 (sin bitácora ni reintentos). */
async function deliverLegacy(
  db: SupabaseClient,
  row: EndpointRow,
  event: WebhookEvent,
  payload: string,
  tsSeconds: number
): Promise<void> {
  if (!(await isDeliverableUrl(row.url))) {
    console.warn('[webhooks] refusing non-public delivery target for', row.id);
    await recordFailure(db, row);
    return;
  }

  let secret: string;
  try {
    secret = decrypt(row.secret);
  } catch (err) {
    console.error('[webhooks] secret decrypt failed for', row.id, err);
    await recordFailure(db, row);
    return;
  }

  let ok = false;
  try {
    const res = await fetch(row.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Wacrm-Event': event,
        'X-Wacrm-Webhook-Id': row.id,
        'X-Wacrm-Signature': buildSignatureHeader(payload, secret, tsSeconds),
      },
      body: payload,
      redirect: 'manual',
      signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
    });
    ok = res.ok;
  } catch {
    ok = false;
  }

  if (ok) {
    const { error } = await db
      .from('webhook_endpoints')
      .update({ failure_count: 0, last_delivery_at: new Date().toISOString() })
      .eq('id', row.id);
    if (error) {
      console.error('[webhooks] endpoint success stamp failed for', row.id, error);
    }
    return;
  }
  await recordFailure(db, row);
}

export interface DeliverySweepSummary {
  claimed: number;
  succeeded: number;
  retrying: number;
  failed: number;
}

/**
 * Procesa las entregas vencidas reclamadas de forma atómica por
 * `claim_due_webhook_deliveries`. Lanza si la migración 162 falta o la
 * base falla; el cron traduce el error a 503/500.
 */
export async function processDueWebhookDeliveries(
  db: SupabaseClient,
  limit: number = 50
): Promise<DeliverySweepSummary> {
  const { data, error } = await db.rpc('claim_due_webhook_deliveries', {
    p_limit: limit,
  });
  if (error) throw error;

  const rows = (data ?? []) as WebhookDeliveryRecord[];
  const summary: DeliverySweepSummary = {
    claimed: rows.length,
    succeeded: 0,
    retrying: 0,
    failed: 0,
  };

  for (const row of rows) {
    let endpoint: WebhookEndpointDeliveryRow | null = null;
    if (row.endpoint_id) {
      const { data: ep, error: epError } = await db
        .from('webhook_endpoints')
        .select('id, url, secret, is_active')
        .eq('id', row.endpoint_id)
        .eq('account_id', row.account_id)
        .maybeSingle();
      if (epError) {
        console.error(
          '[webhooks] endpoint lookup failed for delivery',
          row.id,
          epError
        );
      } else if (ep) {
        endpoint = ep as WebhookEndpointDeliveryRow;
      }
    }

    const result = await attemptWebhookDelivery(db, row, endpoint);
    if (result.ok) summary.succeeded += 1;
    else if (result.status === 'failed') summary.failed += 1;
    else summary.retrying += 1;
  }

  return summary;
}

export type RetryDeliveryOutcome =
  | { kind: 'ok'; result: DeliveryAttemptResult }
  | { kind: 'not_found' }
  | { kind: 'migration'; message: string }
  | { kind: 'already_delivered' }
  | { kind: 'endpoint_unavailable'; message: string }
  | { kind: 'error'; message: string };

/**
 * Reintento manual desde el panel: reinicia los intentos y ejecuta la
 * entrega de inmediato. Si vuelve a fallar, la fila queda en la cola
 * de reintentos automáticos.
 */
export async function retryWebhookDelivery(
  db: SupabaseClient,
  accountId: string,
  deliveryId: string
): Promise<RetryDeliveryOutcome> {
  const { data: row, error } = await db
    .from('webhook_deliveries')
    .select(
      'id, account_id, endpoint_id, endpoint_url, event, payload, status, attempt_count, max_attempts'
    )
    .eq('id', deliveryId)
    .eq('account_id', accountId)
    .maybeSingle();

  if (error) {
    if (isMissingDeliverySchema(error)) {
      return {
        kind: 'migration',
        message: 'Falta aplicar la migración 162_webhook_deliveries.sql.',
      };
    }
    console.error('[webhooks/retry] load error:', error);
    return { kind: 'error', message: 'No se pudo cargar la entrega.' };
  }
  if (!row) return { kind: 'not_found' };

  const delivery = row as WebhookDeliveryRecord;
  if (delivery.status === 'success') return { kind: 'already_delivered' };

  if (!delivery.endpoint_id) {
    return {
      kind: 'endpoint_unavailable',
      message: 'El endpoint de esta entrega ya no existe.',
    };
  }

  const { data: ep, error: epError } = await db
    .from('webhook_endpoints')
    .select('id, url, secret, is_active')
    .eq('id', delivery.endpoint_id)
    .eq('account_id', accountId)
    .maybeSingle();
  if (epError) {
    console.error('[webhooks/retry] endpoint load error:', epError);
    return { kind: 'error', message: 'No se pudo cargar el endpoint.' };
  }
  if (!ep) {
    return {
      kind: 'endpoint_unavailable',
      message: 'El endpoint de esta entrega ya no existe.',
    };
  }
  const endpoint = ep as WebhookEndpointDeliveryRow;
  if (endpoint.is_active === false) {
    return {
      kind: 'endpoint_unavailable',
      message: 'El endpoint está desactivado. Actívelo antes de reintentar.',
    };
  }

  const result = await attemptWebhookDelivery(
    db,
    {
      ...delivery,
      attempt_count: 0,
      max_attempts: MAX_DELIVERY_ATTEMPTS,
    },
    endpoint
  );
  return { kind: 'ok', result };
}
