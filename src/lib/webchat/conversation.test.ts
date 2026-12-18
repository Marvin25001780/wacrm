import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

const h = vi.hoisted(() => ({
  dispatchInboundToFlows: vi.fn(),
  runAutomationsForTrigger: vi.fn(),
  dispatchInboundToAiReply: vi.fn(),
  dispatchWebhookEvent: vi.fn(),
  reopenClosedConversation: vi.fn(),
  claimFirstInboundMessage: vi.fn(),
  findExistingContact: vi.fn(),
  isUniqueViolation: vi.fn(),
}));

vi.mock('@/lib/flows/engine', () => ({
  dispatchInboundToFlows: h.dispatchInboundToFlows,
}));
vi.mock('@/lib/automations/engine', () => ({
  runAutomationsForTrigger: h.runAutomationsForTrigger,
}));
vi.mock('@/lib/ai/auto-reply', () => ({
  dispatchInboundToAiReply: h.dispatchInboundToAiReply,
}));
vi.mock('@/lib/webhooks/deliver', () => ({
  dispatchWebhookEvent: h.dispatchWebhookEvent,
}));
vi.mock('@/lib/conversations/reopen', () => ({
  reopenClosedConversation: h.reopenClosedConversation,
}));
vi.mock('@/lib/conversations/first-inbound', () => ({
  claimFirstInboundMessage: h.claimFirstInboundMessage,
}));
vi.mock('@/lib/contacts/dedupe', () => ({
  findExistingContact: h.findExistingContact,
  isUniqueViolation: h.isUniqueViolation,
}));

import {
  findWebchatConversationBySession,
  ingestWebchatInbound,
  isWebchatSessionToken,
  newWebchatSessionToken,
  type WebchatConversationRow,
} from './conversation';

interface Recorded {
  table: string;
  op: 'insert' | 'update';
  payload: Record<string, unknown>;
}

function makeDb(options?: { promptId?: string | null }) {
  const state = {
    inserts: [] as Recorded[],
    updates: [] as Recorded[],
    rpcs: [] as { name: string; args: unknown }[],
  };

  const db = {
    from(table: string) {
      return {
        insert(payload: Record<string, unknown>) {
          state.inserts.push({ table, op: 'insert', payload });
          return {
            select: () => ({
              single: async () => ({
                data: { id: `${table}-row-1` },
                error: null,
              }),
            }),
          };
        },
        update(payload: Record<string, unknown>) {
          state.updates.push({ table, op: 'update', payload });
          const chain = {
            eq: () => chain,
            neq: () => chain,
            then: (resolve: (v: unknown) => void) =>
              resolve({ data: null, error: null }),
          };
          return chain;
        },
        select() {
          const chain = {
            eq: () => chain,
            neq: () => chain,
            order: () => chain,
            limit: () => chain,
            maybeSingle: async () => ({
              data: options?.promptId ? { id: options.promptId } : null,
              error: null,
            }),
          };
          return chain;
        },
      };
    },
    rpc: async (name: string, args: unknown) => {
      state.rpcs.push({ name, args });
      return { error: null };
    },
  };

  return { db: db as unknown as SupabaseClient, state };
}

const conversation: WebchatConversationRow = {
  id: 'conv-1',
  contact_id: 'contact-1',
  status: 'open',
  first_inbound_at: null,
  external_contact_id: '11111111-1111-1111-1111-111111111111',
};

const baseArgs = {
  accountId: 'acc-1',
  authorId: 'user-1',
  contactId: 'contact-1',
  contactCreated: false,
  conversation,
};

beforeEach(() => {
  vi.clearAllMocks();
  h.dispatchInboundToFlows.mockResolvedValue({ consumed: true });
  h.runAutomationsForTrigger.mockResolvedValue(undefined);
  h.dispatchInboundToAiReply.mockResolvedValue({ replied: false });
  h.dispatchWebhookEvent.mockResolvedValue(undefined);
  h.reopenClosedConversation.mockResolvedValue(false);
  h.claimFirstInboundMessage.mockResolvedValue(false);
});

describe('webchat — ingesta de mensajes del visitante', () => {
  it('identifica sesiones anónimas como UUID y genera tokens aleatorios únicos', () => {
    const a = newWebchatSessionToken();
    const b = newWebchatSessionToken();
    expect(isWebchatSessionToken(a)).toBe(true);
    expect(isWebchatSessionToken(b)).toBe(true);
    expect(a).not.toBe(b);
    expect(isWebchatSessionToken('no-es-uuid')).toBe(false);
    expect(isWebchatSessionToken(undefined)).toBe(false);
  });

  it('consulta la sesión acotada a la cuenta y al canal webchat', async () => {
    const filters: Record<string, unknown> = {};
    const chain: Record<string, unknown> = {};
    for (const method of ['select', 'eq', 'order', 'limit']) {
      chain[method] = (key?: string, value?: unknown) => {
        if (method === 'eq' && key) filters[key] = value;
        return chain;
      };
    }
    chain.maybeSingle = async () => ({ data: conversation, error: null });
    const db = { from: () => chain } as unknown as SupabaseClient;

    const row = await findWebchatConversationBySession(
      db,
      'acc-1',
      conversation.external_contact_id!,
    );
    expect(row?.id).toBe('conv-1');
    expect(filters).toMatchObject({
      account_id: 'acc-1',
      channel: 'webchat',
      external_contact_id: conversation.external_contact_id,
    });
  });

  it('persiste el mensaje como customer/webchat, actualiza contadores y despacha flujos', async () => {
    const { db, state } = makeDb();
    h.claimFirstInboundMessage.mockResolvedValue(true);

    const result = await ingestWebchatInbound(db, {
      ...baseArgs,
      input: { kind: 'text', text: 'Hola, necesito ayuda' },
    });

    expect(result.messageId).toMatch(/^webchat_in_/);

    const msgInsert = state.inserts.find((i) => i.table === 'messages');
    expect(msgInsert?.payload).toMatchObject({
      conversation_id: 'conv-1',
      sender_type: 'customer',
      content_type: 'text',
      content_text: 'Hola, necesito ayuda',
      channel: 'webchat',
      status: 'delivered',
    });

    expect(state.rpcs).toContainEqual({
      name: 'bump_conversation_on_inbound',
      args: {
        p_conversation_id: 'conv-1',
        p_last_message_text: 'Hola, necesito ayuda',
      },
    });
    expect(h.reopenClosedConversation).toHaveBeenCalledWith(db, conversation);
    expect(h.claimFirstInboundMessage).toHaveBeenCalledWith(
      db,
      conversation,
      expect.any(String),
    );

    expect(h.dispatchInboundToFlows).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId: 'acc-1',
        userId: 'user-1',
        contactId: 'contact-1',
        conversationId: 'conv-1',
        isFirstInboundMessage: true,
        message: expect.objectContaining({
          kind: 'text',
          text: 'Hola, necesito ayuda',
        }),
      }),
    );
    // Flujo consumió el mensaje → solo corre el trigger de primer inbound.
    expect(h.runAutomationsForTrigger).toHaveBeenCalledTimes(1);
    expect(h.runAutomationsForTrigger).toHaveBeenCalledWith({
      accountId: 'acc-1',
      triggerType: 'first_inbound_message',
      contactId: 'contact-1',
      context: {
        message_text: 'Hola, necesito ayuda',
        conversation_id: 'conv-1',
        channel: 'webchat',
      },
    });
    // Flujo consumió → la IA no responde.
    expect(h.dispatchInboundToAiReply).not.toHaveBeenCalled();
    expect(h.dispatchWebhookEvent).toHaveBeenCalledWith(
      db,
      'acc-1',
      'message.received',
      expect.objectContaining({ channel: 'webchat', text: 'Hola, necesito ayuda' }),
    );
  });

  it('sin flujo: dispara automatizaciones de mensaje y deja responder a la IA', async () => {
    const { db } = makeDb();
    h.dispatchInboundToFlows.mockResolvedValue({ consumed: false });

    await ingestWebchatInbound(db, {
      ...baseArgs,
      contactCreated: true,
      input: { kind: 'text', text: 'Precios' },
    });

    const triggers = h.runAutomationsForTrigger.mock.calls.map(
      (c) => (c[0] as { triggerType: string }).triggerType,
    );
    expect(triggers).toEqual([
      'new_contact_created',
      'new_message_received',
      'keyword_match',
    ]);
    expect(h.dispatchInboundToAiReply).toHaveBeenCalledWith({
      accountId: 'acc-1',
      conversationId: 'conv-1',
      contactId: 'contact-1',
      configOwnerUserId: 'user-1',
    });
  });

  it('las respuestas a botones/filas se guardan como interactive y enlazan el prompt', async () => {
    const { db, state } = makeDb({ promptId: 'prompt-message-1' });
    h.dispatchInboundToFlows.mockResolvedValue({ consumed: false });

    await ingestWebchatInbound(db, {
      ...baseArgs,
      input: {
        kind: 'interactive_reply',
        replyId: 'btn-1',
        replyTitle: 'Sí',
      },
    });

    const msgInsert = state.inserts.find(
      (i) => i.table === 'messages' && i.payload.sender_type === 'customer',
    );
    expect(msgInsert?.payload).toMatchObject({
      content_type: 'interactive',
      content_text: 'Sí',
      interactive_reply_id: 'btn-1',
      reply_to_message_id: 'prompt-message-1',
      channel: 'webchat',
    });
    expect(h.dispatchInboundToFlows).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.objectContaining({
          kind: 'interactive_reply',
          reply_id: 'btn-1',
          reply_title: 'Sí',
        }),
      }),
    );
    // Respuestas interactivas nunca pasan a la IA.
    expect(h.dispatchInboundToAiReply).not.toHaveBeenCalled();
  });

  it('con background, el fan-out espera a que se ejecute la tarea diferida', async () => {
    const { db } = makeDb();
    const tasks: (() => Promise<void>)[] = [];

    await ingestWebchatInbound(
      db,
      { ...baseArgs, input: { kind: 'text', text: 'Hola' } },
      { background: (task) => tasks.push(task) },
    );

    expect(h.dispatchInboundToFlows).not.toHaveBeenCalled();
    expect(tasks).toHaveLength(1);

    await tasks[0]();
    expect(h.dispatchInboundToFlows).toHaveBeenCalledTimes(1);
    expect(h.dispatchWebhookEvent).toHaveBeenCalledTimes(1);
  });
});
