import type { SupabaseClient } from '@supabase/supabase-js';
import { randomUUID } from 'crypto';

// ============================================================
// Webchat — persistencia de mensajes salientes.
//
// El webchat es un canal "pull": el widget público consulta los
// mensajes de su sesión por polling, así que "enviar" un mensaje es
// insertarlo en `messages` con su `channel = 'webchat'`. Lo usan el
// núcleo compartido de envío (send-message), el motor de flujos y
// el de automatizaciones cuando el hilo es de este canal.
// ============================================================

export type WebchatOutboundContentType =
  | 'text'
  | 'image'
  | 'document'
  | 'audio'
  | 'video'
  | 'interactive';

export interface WebchatOutboundInput {
  accountId: string;
  conversationId: string;
  senderType: 'agent' | 'bot';
  senderId?: string | null;
  contentType: WebchatOutboundContentType;
  text?: string | null;
  mediaUrl?: string | null;
  interactivePayload?: Record<string, unknown> | null;
  replyToMessageId?: string | null;
}

export interface WebchatOutboundResult {
  /** `messages.id` interno. */
  id: string;
  /** Identificador estable del mensaje (`messages.message_id`). */
  message_id: string;
}

export async function persistWebchatOutboundMessage(
  db: SupabaseClient,
  input: WebchatOutboundInput,
): Promise<WebchatOutboundResult> {
  const messageId = `webchat_out_${randomUUID()}`;

  const { data: row, error } = await db
    .from('messages')
    .insert({
      conversation_id: input.conversationId,
      sender_type: input.senderType,
      sender_id: input.senderId ?? null,
      content_type: input.contentType,
      content_text: input.text ?? null,
      media_url: input.mediaUrl ?? null,
      interactive_payload: input.interactivePayload ?? null,
      template_name: null,
      message_id: messageId,
      status: 'sent',
      reply_to_message_id: input.replyToMessageId ?? null,
      channel: 'webchat',
    })
    .select('id')
    .single();

  if (error || !row) {
    console.error('[webchat] outbound insert error:', error);
    throw new Error(
      `No se pudo guardar el mensaje de webchat: ${error?.message ?? 'sin fila'}`,
    );
  }

  const now = new Date().toISOString();
  const preview =
    (input.text ?? '').trim() ||
    (input.contentType === 'interactive'
      ? '[Opciones]'
      : `[${input.contentType}]`);

  await db
    .from('conversations')
    .update({
      last_message_text: preview,
      last_message_at: now,
      updated_at: now,
      // Un asesor humano respondio: Sofia se pausa en este hilo.
      ...(input.senderType === 'agent' ? { ai_autoreply_disabled: true } : {}),
    })
    .eq('id', input.conversationId)
    .eq('account_id', input.accountId);

  // Un agente humano respondiendo pausa cualquier flujo activo del
  // contacto (misma semántica que el resto de canales). Un bot que
  // responde como parte del flujo/IA no lo pausa.
  if (input.senderType === 'agent') {
    try {
      const { error: pauseErr } = await db
        .from('flow_runs')
        .update({
          status: 'paused_by_agent',
          ended_at: now,
          end_reason: 'agent_replied',
        })
        .eq('account_id', input.accountId)
        .eq('status', 'active')
        .eq('conversation_id', input.conversationId);
      if (pauseErr) {
        console.error('[webchat] pause-on-agent-send failed:', pauseErr.message);
      }
    } catch (err) {
      console.error(
        '[webchat] pause-on-agent-send threw:',
        err instanceof Error ? err.message : err,
      );
    }
  }

  return { id: row.id as string, message_id: messageId };
}
