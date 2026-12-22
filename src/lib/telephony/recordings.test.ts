import type { SupabaseClient } from '@supabase/supabase-js';
import { EgressStatus } from 'livekit-server-sdk';
import { describe, expect, it } from 'vitest';

import { telephonyEnv } from './env';
import {
  canReconcileRecording,
  recordEgressOutcome,
  resolveRecordingOutcome,
  type RecordingCallRow,
} from './recordings';

const env = telephonyEnv({
  LIVEKIT_URL: 'wss://lk.example.com',
  LIVEKIT_API_KEY: 'key',
  LIVEKIT_API_SECRET: 'secret',
  TELEPHONY_RECORDINGS_PUBLIC_BASE_URL:
    'https://proj.supabase.co/storage/v1/object/public/recordings',
});

const call: RecordingCallRow = {
  id: 'call-1',
  account_id: 'acc-1',
  recording_egress_id: 'EG_1',
  recording_url: null,
  transcript_status: 'none',
};

describe('resolveRecordingOutcome', () => {
  it('deja pendiente mientras Egress sigue trabajando', () => {
    for (const status of [
      EgressStatus.EGRESS_STARTING,
      EgressStatus.EGRESS_ACTIVE,
      EgressStatus.EGRESS_ENDING,
    ]) {
      expect(resolveRecordingOutcome({ status }, env)).toEqual({
        state: 'pending',
        url: null,
        error: null,
      });
    }
  });

  it('arma la URL con filename y la base pública aunque location venga mal codificada', () => {
    const outcome = resolveRecordingOutcome(
      {
        status: EgressStatus.EGRESS_COMPLETE,
        fileResults: [
          {
            filename: 'acc-1/call-1.ogg',
            location:
              'https://proj.storage.supabase.co%2Fstorage%2Fv1%2Fs3/recordings/acc-1/call-1.ogg',
          },
        ],
      },
      env
    );
    expect(outcome).toEqual({
      state: 'ready',
      url: 'https://proj.supabase.co/storage/v1/object/public/recordings/acc-1/call-1.ogg',
      error: null,
    });
  });

  it('usa la ubicación https si no hay base pública', () => {
    const sinBase = telephonyEnv({
      LIVEKIT_URL: 'wss://lk.example.com',
      LIVEKIT_API_KEY: 'key',
      LIVEKIT_API_SECRET: 'secret',
    });
    const outcome = resolveRecordingOutcome(
      {
        status: EgressStatus.EGRESS_COMPLETE,
        fileResults: [
          {
            filename: 'acc-1/call-1.ogg',
            location: 'https://cdn.example.com/acc-1/call-1.ogg',
          },
        ],
      },
      sinBase
    );
    expect(outcome.state).toBe('ready');
    expect(outcome.url).toBe('https://cdn.example.com/acc-1/call-1.ogg');
  });

  it('marca fallo si Egress terminó sin archivo descargable', () => {
    const outcome = resolveRecordingOutcome(
      { status: EgressStatus.EGRESS_COMPLETE, fileResults: [] },
      env
    );
    expect(outcome.state).toBe('failed');
    expect(outcome.url).toBeNull();
    expect(outcome.error).toMatch(/sin una grabación descargable/);
  });

  it('marca fallo con estado fallido o error de Egress', () => {
    expect(
      resolveRecordingOutcome(
        { status: EgressStatus.EGRESS_FAILED, error: 'cupo agotado' },
        env
      )
    ).toMatchObject({ state: 'failed', error: 'cupo agotado' });
    expect(
      resolveRecordingOutcome(
        {
          status: EgressStatus.EGRESS_COMPLETE,
          error: 'se cayó la sala',
          fileResults: [{ filename: 'acc-1/call-1.ogg' }],
        },
        env
      )
    ).toMatchObject({ state: 'failed', error: 'se cayó la sala' });
  });
});

function fakeDb(options: { existingFailure?: boolean } = {}) {
  const updates: Array<{
    table: string;
    patch: Record<string, unknown>;
    id: string;
  }> = [];
  const inserts: Array<{ table: string; row: Record<string, unknown> }> = [];

  const db = {
    from(table: string) {
      return {
        update(patch: Record<string, unknown>) {
          return {
            eq(_col: string, id: string) {
              updates.push({ table, patch, id });
              return Promise.resolve({ error: null });
            },
          };
        },
        insert(row: Record<string, unknown>) {
          inserts.push({ table, row });
          return Promise.resolve({ error: null });
        },
        select() {
          return {
            eq() {
              return {
                eq() {
                  return {
                    limit() {
                      return {
                        maybeSingle() {
                          return Promise.resolve({
                            data: options.existingFailure
                              ? { id: 'evt-failure' }
                              : null,
                            error: null,
                          });
                        },
                      };
                    },
                  };
                },
              };
            },
          };
        },
      };
    },
  };

  return { db: db as unknown as SupabaseClient, updates, inserts };
}

const readyInfo = {
  egressId: 'EG_1',
  status: EgressStatus.EGRESS_COMPLETE,
  fileResults: [
    {
      filename: 'acc-1/call-1.ogg',
      location:
        'https://proj.storage.supabase.co%2Fstorage%2Fv1%2Fs3/recordings/acc-1/call-1.ogg',
    },
  ],
};

describe('canReconcileRecording', () => {
  const now = Date.parse('2026-12-21T12:00:00Z');
  const base = {
    recording_url: null,
    recording_egress_id: 'EG_1',
    status: 'ended' as const,
    ended_at: '2026-12-21T11:55:00Z',
  };

  it('acepta una llamada terminada reciente sin URL', () => {
    expect(canReconcileRecording(base, now)).toBe(true);
  });

  it('descarta llamadas con URL, en curso, sin egress o antiguas', () => {
    expect(
      canReconcileRecording({ ...base, recording_url: 'https://x/a.ogg' }, now)
    ).toBe(false);
    expect(canReconcileRecording({ ...base, status: 'active' }, now)).toBe(false);
    expect(canReconcileRecording({ ...base, recording_egress_id: null }, now)).toBe(
      false
    );
    expect(
      canReconcileRecording({ ...base, ended_at: '2026-12-19T11:55:00Z' }, now)
    ).toBe(false);
    expect(canReconcileRecording({ ...base, ended_at: null }, now)).toBe(false);
  });
});

describe('recordEgressOutcome', () => {
  it('guarda la URL, deja la transcripción pendiente y registra el evento', async () => {
    const { db, updates, inserts } = fakeDb();
    const result = await recordEgressOutcome(db, call, readyInfo, env);

    expect(result.updated).toBe(true);
    expect(result.patch).toEqual({
      recording_url:
        'https://proj.supabase.co/storage/v1/object/public/recordings/acc-1/call-1.ogg',
      transcript_status: 'pending',
    });
    expect(updates).toEqual([
      {
        table: 'call_sessions',
        id: 'call-1',
        patch: result.patch,
      },
    ]);
    expect(inserts).toHaveLength(1);
    expect(inserts[0]).toMatchObject({
      table: 'call_events',
      row: {
        account_id: 'acc-1',
        call_id: 'call-1',
        type: 'recording_ready',
        payload: { egress_id: 'EG_1', filename: 'acc-1/call-1.ogg' },
      },
    });
  });

  it('es idempotente con la misma URL y no pisa una transcripción terminada', async () => {
    const same = fakeDb();
    const repeated = await recordEgressOutcome(
      same.db,
      { ...call, recording_url: `${env.recordingsPublicBaseUrl}/acc-1/call-1.ogg` },
      readyInfo,
      env
    );
    expect(repeated.updated).toBe(false);
    expect(same.updates).toHaveLength(0);
    expect(same.inserts).toHaveLength(0);

    const done = fakeDb();
    const result = await recordEgressOutcome(
      done.db,
      { ...call, transcript_status: 'done' },
      readyInfo,
      env
    );
    expect(result.patch?.transcript_status).toBe('done');
  });

  it('registra el fallo una sola vez y no borra una URL válida', async () => {
    const { db, updates, inserts } = fakeDb();
    const result = await recordEgressOutcome(
      db,
      call,
      { egressId: 'EG_1', status: EgressStatus.EGRESS_FAILED, error: 'sin cuota' },
      env
    );
    expect(result.updated).toBe(true);
    expect(updates[0]).toMatchObject({
      table: 'call_sessions',
      patch: { recording_url: null, transcript_status: 'none' },
    });
    expect(inserts[0]).toMatchObject({
      table: 'call_events',
      row: { type: 'recording_failed', payload: { error: 'sin cuota' } },
    });

    const duplicado = fakeDb({ existingFailure: true });
    const repeated = await recordEgressOutcome(
      duplicado.db,
      call,
      { egressId: 'EG_1', status: EgressStatus.EGRESS_ABORTED },
      env
    );
    expect(repeated.updated).toBe(false);
    expect(duplicado.updates).toHaveLength(0);
    expect(duplicado.inserts).toHaveLength(0);

    const conUrl = fakeDb();
    const protectedResult = await recordEgressOutcome(
      conUrl.db,
      {
        ...call,
        recording_url:
          'https://proj.supabase.co/storage/v1/object/public/recordings/acc-1/call-1.ogg',
      },
      { egressId: 'EG_1', status: EgressStatus.EGRESS_FAILED },
      env
    );
    expect(protectedResult.updated).toBe(false);
    expect(conUrl.updates).toHaveLength(0);
  });
});
