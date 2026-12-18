import type { SupabaseClient } from '@supabase/supabase-js';
import { randomUUID } from 'crypto';

import { findExistingContact, isUniqueViolation } from '@/lib/contacts/dedupe';
import { reopenClosedConversation } from '@/lib/conversations/reopen';
import { claimFirstInboundMessage } from '@/lib/conversations/first-inbound';
import { dispatchInboundToFlows } from '@/lib/flows/engine';
import { runAutomationsForTrigger } from '@/lib/automations/engine';
import { dispatchInboundToAiReply } from '@/lib/ai/auto-reply';
import { dispatchWebhookEvent } from '@/lib/webhooks/deliver';

// ============================================================
// Webchat — conversación real a partir del widget público.
//
// El formulario público ya no solo captura un Lead: crea/reutiliza
// Contacto, abre una conversación `channel = 'webchat'` y mete el
// mensaje del visitante por el MISMO tubo que un inbound de WhatsApp
// (flujos → automatizaciones → agente de IA). La sesión anónima del
// widget es un UUID aleatorio guardado en `conversations.external_contact_id`
// (el índice `idx_conversations_channel_external` ya existe desde 047),
// así el visitante solo puede leer/escribir SU hilo sin sesión de usuario.
// ============================================================

export interface WebchatConfigRow {
  account_id: string;
  created_by: string | null;
  enabled: boolean;
}

export interface WebchatInboundInput {
  kind: 'text' | 'interactive_reply';
  text?: string;
  replyId?: string;
  replyTitle?: string;
}

export interface WebchatConversationRow {
  id: string;
  contact_id: string;
  status: string;
  first_inbound_at?: string | null;
  external_contact_id?: string | null;
}

export interface IngestWebchatOptions {
  /** Programa trabajo fuera de la respuesta HTTP (p. ej. `after` de
   *  Next). Si no se pasa, todo se espera antes de responder. */
  background?: (task: () => Promise<void>) => void;
}

export interface IngestWebchatResult {
  messageRowId: string;
  messageId: string;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isWebchatSessionToken(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}

export function newWebchatSessionToken(): string {
  return randomUUID();
}

/** Dueño de los inserts si el creador del widget ya no existe. */
export async function resolveWebchatAuthorId(
  db: SupabaseClient,
  accountId: string,
  createdBy: string | null,
): Promise<string | null> {
  if (createdBy) return createdBy;
  const { data: member } = await db
    .from('account_members')
    .select('user_id')
    .eq('account_id', accountId)
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle();
  const memberId = (member as { user_id?: string } | null)?.user_id ?? null;
  if (memberId) return memberId;
  const { data: owner } = await db
    .from('accounts')
    .select('owner_user_id')
    .eq('id', accountId)
    .maybeSingle();
  return (owner as { owner_user_id?: string } | null)?.owner_user_id ?? null;
}

export async function findWebchatConversationBySession(
  db: SupabaseClient,
  accountId: string,
  session: string,
): Promise<WebchatConversationRow | null> {
  const { data, error } = await db
    .from('conversations')
    .select('id, contact_id, status, first_inbound_at, external_contact_id')
    .eq('account_id', accountId)
    .eq('channel', 'webchat')
    .eq('external_contact_id', session)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) {
    console.error('[webchat] session lookup failed:', error.message);
    return null;
  }
  return (data as WebchatConversationRow | null) ?? null;
}

export interface WebchatContactInput {
  accountId: string;
  authorId: string;
  name: string;
  phone: string | null;
  email: string | null;
}

/**
 * Busca un contacto existente por teléfono (mismo criterio que el
 * webhook/CSV) o por email exacto (case-insensitive) y, si no hay,
 * crea uno nuevo. Devuelve también si la fila se acaba de crear para
 * el disparador `new_contact_created`.
 */
export async function findOrCreateWebchatContact(
  db: SupabaseClient,
  input: WebchatContactInput,
): Promise<{ contactId: string; created: boolean }> {
  const { accountId, authorId, name, phone, email } = input;

  let existing: { id: string; name?: string | null; email?: string | null; phone?: string | null } | null =
    null;

  if (phone) {
    const byPhone = await findExistingContact(db, accountId, phone);
    if (byPhone) {
      existing = {
        id: byPhone.id,
        name: byPhone.name ?? null,
        email: (byPhone.email as string | null | undefined) ?? null,
        phone: byPhone.phone ?? null,
      };
    }
  }

  if (!existing && email) {
    const lower = email.toLowerCase();
    const { data: candidates } = await db
      .from('contacts')
      .select('id, name, email, phone')
      .eq('account_id', accountId)
      .ilike('email', email)
      .limit(5);
    const hit = (candidates ?? []).find(
      (row) =>
        typeof (row as { email?: unknown }).email === 'string' &&
        ((row as { email: string }).email ?? '').toLowerCase() === lower,
    );
    if (hit) {
      existing = hit as {
        id: string;
        name?: string | null;
        email?: string | null;
        phone?: string | null;
      };
    }
  }

  if (existing) {
    // Completa solo campos vacíos; no pisa lo que un agente editó.
    const patch: Record<string, unknown> = {};
    if (name && !existing.name) patch.name = name;
    if (email && !existing.email) patch.email = email;
    if (phone && !existing.phone) patch.phone = phone;
    if (Object.keys(patch).length > 0) {
      patch.updated_at = new Date().toISOString();
      await db.from('contacts').update(patch).eq('id', existing.id);
    }
    return { contactId: existing.id, created: false };
  }

  const { data: created, error } = await db
    .from('contacts')
    .insert({
      account_id: accountId,
      user_id: authorId,
      name,
      phone: phone || null,
      email: email || null,
    })
    .select('id')
    .single();

  if (error || !created) {
    if (isUniqueViolation(error) && phone) {
      const raced = await findExistingContact(db, accountId, phone);
      if (raced) return { contactId: raced.id, created: false };
    }
    console.error('[webchat] contact create error:', error);
    throw new Error('No se pudo crear el contacto.');
  }

  return { contactId: created.id as string, created: true };
}

export async function createWebchatConversation(
  db: SupabaseClient,
  input: {
    accountId: string;
    authorId: string;
    contactId: string;
    session: string;
  },
): Promise<WebchatConversationRow> {
  const { data, error } = await db
    .from('conversations')
    .insert({
      account_id: input.accountId,
      user_id: input.authorId,
      contact_id: input.contactId,
      channel: 'webchat',
      external_contact_id: input.session,
      status: 'open',
    })
    .select('id, contact_id, status, first_inbound_at, external_contact_id')
    .single();

  if (error || !data) {
    console.error('[webchat] conversation create error:', error);
    throw new Error('No se pudo abrir la conversación.');
  }
  return data as WebchatConversationRow;
}

/**
 * Inserta el mensaje del visitante y dispara el mismo fan-out que un
 * inbound de WhatsApp: flujos, automatizaciones y agente de IA.
 */
export async function ingestWebchatInbound(
  db: SupabaseClient,
  args: {
    accountId: string;
    authorId: string;
    contactId: string;
    contactCreated: boolean;
    conversation: WebchatConversationRow;
    input: WebchatInboundInput;
  },
  options: IngestWebchatOptions = {},
): Promise<IngestWebchatResult> {
  const { accountId, authorId, contactId, contactCreated, conversation, input } =
    args;

  const isInteractive = input.kind === 'interactive_reply';
  const inboundText = isInteractive
    ? (input.replyTitle ?? input.replyId ?? '').trim()
    : (input.text ?? '').trim();
  const contentText = inboundText || (isInteractive ? '[Respuesta interactiva]' : '');

  // Para una respuesta interactiva, enlazar con el mensaje que contenía
  // los botones/filas (el widget solo deja pulsar el último).
  let replyToMessageId: string | null = null;
  if (isInteractive) {
    const { data: prompt } = await db
      .from('messages')
      .select('id')
      .eq('conversation_id', conversation.id)
      .neq('sender_type', 'customer')
      .eq('content_type', 'interactive')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    replyToMessageId = (prompt as { id?: string } | null)?.id ?? null;
  }

  const messageId = `webchat_in_${randomUUID()}`;

  const { data: inserted, error: insertErr } = await db
    .from('messages')
    .insert({
      conversation_id: conversation.id,
      sender_type: 'customer',
      content_type: isInteractive ? 'interactive' : 'text',
      content_text: contentText,
      media_url: null,
      message_id: messageId,
      status: 'delivered',
      reply_to_message_id: replyToMessageId,
      interactive_reply_id: isInteractive ? (input.replyId ?? null) : null,
      channel: 'webchat',
    })
    .select('id')
    .single();

  if (insertErr || !inserted) {
    console.error('[webchat] inbound insert error:', insertErr);
    throw new Error('No se pudo guardar el mensaje.');
  }

  const { error: bumpErr } = await db.rpc('bump_conversation_on_inbound', {
    p_conversation_id: conversation.id,
    p_last_message_text: contentText || '[mensaje]',
  });
  if (bumpErr) {
    console.error('[webchat] bump conversation error:', bumpErr.message);
  }

  await reopenClosedConversation(db, conversation);
  const isFirstInboundMessage = await claimFirstInboundMessage(
    db,
    conversation,
    new Date().toISOString(),
  );

  const dispatch = async () => {
    const flowResult = await dispatchInboundToFlows({
      accountId,
      userId: authorId,
      contactId,
      conversationId: conversation.id,
      message: isInteractive
        ? {
            kind: 'interactive_reply',
            reply_id: input.replyId ?? '',
            reply_title: inboundText,
            meta_message_id: messageId,
          }
        : {
            kind: 'text',
            text: inboundText,
            meta_message_id: messageId,
          },
      isFirstInboundMessage,
    });
    const flowConsumed = flowResult.consumed;

    const triggers: (
      | 'new_contact_created'
      | 'first_inbound_message'
      | 'new_message_received'
      | 'keyword_match'
    )[] = [];
    if (contactCreated) triggers.unshift('new_contact_created');
    if (isFirstInboundMessage) triggers.unshift('first_inbound_message');
    if (!flowConsumed) {
      triggers.push('new_message_received', 'keyword_match');
    }

    for (const triggerType of triggers) {
      await runAutomationsForTrigger({
        accountId,
        triggerType,
        contactId,
        context: {
          message_text: inboundText,
          conversation_id: conversation.id,
          channel: 'webchat',
        },
      }).catch((err) =>
        console.error('[webchat] automation dispatch failed:', err),
      );
    }

    if (!flowConsumed && !isInteractive && inboundText) {
      await dispatchInboundToAiReply({
        accountId,
        conversationId: conversation.id,
        contactId,
        configOwnerUserId: authorId,
      });
    }

    await dispatchWebhookEvent(db, accountId, 'message.received', {
      conversation_id: conversation.id,
      contact_id: contactId,
      whatsapp_message_id: messageId,
      content_type: isInteractive ? 'interactive' : 'text',
      text: contentText,
      channel: 'webchat',
    });
  };

  if (options.background) {
    options.background(dispatch);
  } else {
    await dispatch();
  }

  return {
    messageRowId: inserted.id as string,
    messageId,
  };
}
