import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

vi.mock('@/lib/whatsapp/encryption', () => ({
  decrypt: (s: string) => s,
  encrypt: (s: string) => s,
}));

// Control the SSRF guard per-test.
vi.mock('@/lib/webhooks/ssrf', () => ({
  isDeliverableUrl: vi.fn(async () => true),
}));

import {
  dispatchWebhookEvent,
  attemptWebhookDelivery,
  retryDelaySeconds,
  MAX_CONSECUTIVE_FAILURES,
  MAX_DELIVERY_ATTEMPTS,
} from './deliver';
import { isDeliverableUrl } from './ssrf';

interface Row {
  id: string;
  url: string;
  secret: string;
}
interface Calls {
  updates: { table: string; id: string | null; payload: Record<string, unknown> }[];
  inserts: Record<string, unknown>[];
  rpcs: { name: string; args: Record<string, unknown> }[];
}

function makeDb(rows: Row[], calls: Calls) {
  let deliverySeq = 0;
  const from = (table: string) => {
    let mode: 'select' | 'insert' | 'update' = 'select';
    let payload: Record<string, unknown> = {};
    const eqs: Record<string, unknown> = {};
    const b: Record<string, unknown> = {
      select: () => b,
      eq: (col: string, val: unknown) => {
        eqs[col] = val;
        return b;
      },
      contains: () => Promise.resolve({ data: rows, error: null }),
      insert: (p: Record<string, unknown>) => {
        mode = 'insert';
        payload = p;
        return b;
      },
      update: (p: Record<string, unknown>) => {
        mode = 'update';
        payload = p;
        return b;
      },
      single: () => {
        if (table === 'webhook_deliveries' && mode === 'insert') {
          deliverySeq += 1;
          calls.inserts.push(payload);
          return Promise.resolve({
            data: { id: `delivery-${deliverySeq}` },
            error: null,
          });
        }
        return Promise.resolve({ data: null, error: null });
      },
      then: (resolve: (v: unknown) => unknown) => {
        if (mode === 'update') {
          calls.updates.push({
            table,
            id: (eqs.id as string | undefined) ?? null,
            payload,
          });
          return resolve({ data: null, error: null });
        }
        if (mode === 'select' && table === 'webhook_endpoints') {
          return resolve({ data: rows, error: null });
        }
        return resolve({ data: [], error: null });
      },
    };
    return b;
  };
  const rpc = (name: string, args: Record<string, unknown>) => {
    calls.rpcs.push({ name, args });
    return Promise.resolve({ data: null, error: null });
  };
  return { from, rpc } as unknown as SupabaseClient;
}

const emptyCalls = (): Calls => ({ updates: [], inserts: [], rpcs: [] });

beforeEach(() => {
  vi.mocked(isDeliverableUrl).mockResolvedValue(true);
  vi.stubGlobal('fetch', vi.fn());
});
afterEach(() => vi.unstubAllGlobals());

describe('retryDelaySeconds', () => {
  it('crece 1, 5, 15 y 60 min y devuelve null al agotar los intentos', () => {
    expect(retryDelaySeconds(1)).toBe(60);
    expect(retryDelaySeconds(2)).toBe(300);
    expect(retryDelaySeconds(3)).toBe(900);
    expect(retryDelaySeconds(4)).toBe(3600);
    expect(retryDelaySeconds(5)).toBeNull();
    expect(retryDelaySeconds(5, MAX_DELIVERY_ATTEMPTS)).toBeNull();
  });
});

describe('dispatchWebhookEvent', () => {
  it('registra la entrega, firma + POST (sin redirigir) y la marca exitosa', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ ok: true, status: 200 } as Response);
    vi.stubGlobal('fetch', fetchMock);
    const calls = emptyCalls();

    await dispatchWebhookEvent(
      makeDb([{ id: 'a', url: 'https://a.test/hook', secret: 's1' }], calls),
      'acct-1',
      'message.received',
      { x: 1 }
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, opts] = fetchMock.mock.calls[0];
    expect(url).toBe('https://a.test/hook');
    expect(opts.redirect).toBe('manual');
    expect(opts.headers['X-Wacrm-Event']).toBe('message.received');
    expect(opts.headers['X-Wacrm-Signature']).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
    // Payload carries a dedupe id.
    expect(JSON.parse(opts.body).id).toMatch(/[0-9a-f-]{36}/);

    expect(calls.inserts).toHaveLength(1);
    expect(calls.inserts[0]).toMatchObject({
      account_id: 'acct-1',
      endpoint_id: 'a',
      event: 'message.received',
      status: 'pending',
    });

    const deliveryUpdate = calls.updates.find(
      (u) => u.table === 'webhook_deliveries'
    );
    expect(deliveryUpdate?.payload).toMatchObject({
      status: 'success',
      attempt_count: 1,
      last_status_code: 200,
    });
    const endpointUpdate = calls.updates.find(
      (u) => u.table === 'webhook_endpoints'
    );
    expect(endpointUpdate).toMatchObject({
      id: 'a',
      payload: { failure_count: 0 },
    });
    expect(calls.rpcs).toHaveLength(0);
  });

  it('en error HTTP deja la entrega en reintento y registra el fallo atómico', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: false, status: 500 } as Response)
    );
    const calls = emptyCalls();

    await dispatchWebhookEvent(
      makeDb([{ id: 'b', url: 'https://b.test/hook', secret: 's2' }], calls),
      'acct-1',
      'message.received',
      {}
    );

    expect(calls.rpcs[0]).toEqual({
      name: 'record_webhook_failure',
      args: { endpoint_id: 'b', max_failures: MAX_CONSECUTIVE_FAILURES },
    });
    const deliveryUpdate = calls.updates.find(
      (u) => u.table === 'webhook_deliveries'
    );
    expect(deliveryUpdate?.payload).toMatchObject({
      status: 'pending',
      attempt_count: 1,
      last_status_code: 500,
    });
    expect(deliveryUpdate?.payload.next_attempt_at).toEqual(expect.any(String));
    expect(
      calls.updates.find((u) => u.table === 'webhook_endpoints')
    ).toBeUndefined();
  });

  it('bloquea un destino no público (SSRF) sin hacer fetch y marca la entrega fallida', async () => {
    vi.mocked(isDeliverableUrl).mockResolvedValue(false);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const calls = emptyCalls();

    await dispatchWebhookEvent(
      makeDb([{ id: 'c', url: 'https://127.0.0.1/hook', secret: 's3' }], calls),
      'acct-1',
      'message.received',
      {}
    );

    expect(fetchMock).not.toHaveBeenCalled();
    expect(calls.rpcs[0].name).toBe('record_webhook_failure');
    expect(
      calls.updates.find((u) => u.table === 'webhook_deliveries')?.payload
    ).toMatchObject({ status: 'failed', next_attempt_at: null });
  });

  it('no hace nada si no hay endpoints suscritos', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const calls = emptyCalls();
    await dispatchWebhookEvent(
      makeDb([], calls),
      'acct-1',
      'message.received',
      {}
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(calls.rpcs).toHaveLength(0);
    expect(calls.updates).toHaveLength(0);
    expect(calls.inserts).toHaveLength(0);
  });
});

describe('attemptWebhookDelivery', () => {
  it('marca la entrega como fallida definitiva al agotar los intentos', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: false, status: 503 } as Response)
    );
    const calls = emptyCalls();
    const db = makeDb([{ id: 'e', url: 'https://e.test/hook', secret: 's' }], calls);

    const result = await attemptWebhookDelivery(
      db,
      {
        id: 'delivery-9',
        account_id: 'acct-1',
        endpoint_id: 'e',
        endpoint_url: 'https://e.test/hook',
        event: 'message.received',
        payload: { id: 'evt-1', event: 'message.received', data: {} },
        status: 'pending',
        attempt_count: MAX_DELIVERY_ATTEMPTS - 1,
        max_attempts: MAX_DELIVERY_ATTEMPTS,
      },
      { id: 'e', url: 'https://e.test/hook', secret: 's', is_active: true }
    );

    expect(result.ok).toBe(false);
    expect(result.status).toBe('failed');
    expect(result.attempt_count).toBe(MAX_DELIVERY_ATTEMPTS);
    expect(result.next_attempt_at).toBeNull();
    expect(
      calls.updates.find((u) => u.table === 'webhook_deliveries')?.payload
    ).toMatchObject({ status: 'failed', attempt_count: MAX_DELIVERY_ATTEMPTS });
  });

  it('da la entrega por fallida si el endpoint está desactivado', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const calls = emptyCalls();
    const db = makeDb([], calls);

    const result = await attemptWebhookDelivery(
      db,
      {
        id: 'delivery-10',
        account_id: 'acct-1',
        endpoint_id: 'e',
        endpoint_url: 'https://e.test/hook',
        event: 'message.received',
        payload: { id: 'evt-1' },
        status: 'pending',
        attempt_count: 0,
        max_attempts: MAX_DELIVERY_ATTEMPTS,
      },
      { id: 'e', url: 'https://e.test/hook', secret: 's', is_active: false }
    );

    expect(fetchMock).not.toHaveBeenCalled();
    expect(result).toMatchObject({ status: 'failed', ok: false });
    expect(result.error).toContain('desactivado');
  });
});
