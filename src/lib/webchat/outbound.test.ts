import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

import { persistWebchatOutboundMessage } from './outbound';

interface Recorded {
  table: string;
  op: 'insert' | 'update';
  payload: Record<string, unknown>;
}

function makeDb() {
  const state = {
    inserts: [] as Recorded[],
    updates: [] as Recorded[],
  };

  const db = {
    from(table: string) {
      return {
        insert(payload: Record<string, unknown>) {
          state.inserts.push({ table, op: 'insert', payload });
          return {
            select: () => ({
              single: async () => ({
                data: { id: 'out-row-1' },
                error: null,
              }),
            }),
          };
        },
        update(payload: Record<string, unknown>) {
          state.updates.push({ table, op: 'update', payload });
          const chain = {
            eq: () => chain,
            then: (resolve: (v: unknown) => void) =>
              resolve({ data: null, error: null }),
          };
          return chain;
        },
      };
    },
  };

  return { db: db as unknown as SupabaseClient, state };
}

describe('webchat — persistencia de mensajes salientes', () => {
  it('inserta el mensaje en el canal webchat y refresca el preview del hilo', async () => {
    const { db, state } = makeDb();

    const out = await persistWebchatOutboundMessage(db, {
      accountId: 'acc-1',
      conversationId: 'conv-1',
      senderType: 'bot',
      contentType: 'text',
      text: '¡Hola! ¿En qué te ayudo?',
    });

    expect(out.id).toBe('out-row-1');
    expect(out.message_id).toMatch(/^webchat_out_/);

    const msgInsert = state.inserts.find((i) => i.table === 'messages');
    expect(msgInsert?.payload).toMatchObject({
      conversation_id: 'conv-1',
      sender_type: 'bot',
      sender_id: null,
      content_type: 'text',
      content_text: '¡Hola! ¿En qué te ayudo?',
      status: 'sent',
      channel: 'webchat',
    });
    expect(msgInsert?.payload.message_id).toBe(out.message_id);

    const convUpdate = state.updates.find(
      (u) => u.table === 'conversations',
    );
    expect(convUpdate?.payload).toMatchObject({
      last_message_text: '¡Hola! ¿En qué te ayudo?',
    });
    expect(convUpdate?.payload).toHaveProperty('last_message_at');

    // Un bot respondiendo no pausa flujos activos ni la IA.
    expect(state.updates.some((u) => u.table === 'flow_runs')).toBe(false);
    expect(convUpdate?.payload).not.toHaveProperty('ai_autoreply_disabled');
  });

  it('un agente humano respondiendo por webchat pausa los flujos activos', async () => {
    const { db, state } = makeDb();

    await persistWebchatOutboundMessage(db, {
      accountId: 'acc-1',
      conversationId: 'conv-1',
      senderType: 'agent',
      senderId: 'user-1',
      contentType: 'interactive',
      text: 'Elige una opción',
      interactivePayload: { kind: 'buttons', buttons: [] },
    });

    const msgInsert = state.inserts.find((i) => i.table === 'messages');
    expect(msgInsert?.payload).toMatchObject({
      sender_type: 'agent',
      sender_id: 'user-1',
      content_type: 'interactive',
      interactive_payload: { kind: 'buttons', buttons: [] },
      channel: 'webchat',
    });

    const convUpdate = state.updates.find((u) => u.table === 'conversations');
    expect(convUpdate?.payload).toMatchObject({ ai_autoreply_disabled: true });

    const pause = state.updates.find((u) => u.table === 'flow_runs');
    expect(pause?.payload).toMatchObject({
      status: 'paused_by_agent',
      end_reason: 'agent_replied',
    });
  });

  it('usa un preview legible si el saliente no trae texto', async () => {
    const { db, state } = makeDb();

    await persistWebchatOutboundMessage(db, {
      accountId: 'acc-1',
      conversationId: 'conv-1',
      senderType: 'bot',
      contentType: 'image',
      mediaUrl: 'https://example.com/a.png',
    });

    const convUpdate = state.updates.find(
      (u) => u.table === 'conversations',
    );
    expect(convUpdate?.payload.last_message_text).toBe('[image]');
  });
});
