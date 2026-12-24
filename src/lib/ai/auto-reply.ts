import { supabaseAdmin } from './admin-client'
import { loadAiConfig } from './config'
import { buildConversationContext } from './context'
import { generateReply } from './generate'
import { buildSystemPrompt, aiReplyDebounceMs } from './defaults'
import { loadActiveAgent } from './agent-prompt'
import { isWithinBusinessHours } from './business-hours'
import { agentRespondsOn, normalizeConversationChannel } from './channels'
import { runAgentTurn } from './agent-turn'
import {
  ensureAudioTranscript,
  lastMessageIsUntranscribedAudio,
  loadTranscriptionConfig,
} from './transcribe'
import { sendMessageToConversation } from '@/lib/whatsapp/send-message'
import { notifyAiHandoff, recordAiHandoffNote } from './handoff'
import { recordUnansweredQuestion } from './unanswered'
import { resolveAssignmentAgent } from '@/lib/assignments/resolve'
import { visionProvider } from '@/lib/collections/receipt-ocr'
import type { ChatMessage } from './types'

interface DispatchArgs {
  accountId: string
  conversationId: string
  contactId: string
  configOwnerUserId: string
}

/**
 * Motivo por el que el motor no contestó. Se registra en el log del
 * servidor y lo usa el diagnóstico de Ajustes → Asistente de IA para
 * explicar el silencio sin adivinar.
 */
export type AiReplyReason =
  | 'replied'
  | 'no_config'
  | 'auto_reply_disabled'
  | 'conversation_not_found'
  | 'channel_not_covered'
  | 'automation_owns_messages'
  | 'assigned_to_human'
  | 'ai_paused'
  | 'outside_hours'
  | 'already_answered'
  | 'conversation_closed'
  | 'max_replies_reached'
  | 'processing_lock'
  | 'audio_not_transcribed'
  | 'image_without_vision'
  | 'empty_context'
  | 'handoff'
  | 'slot_not_claimed'
  | 'error'

export interface AiReplyOutcome {
  replied: boolean
  reason: AiReplyReason
  /** Mensaje técnico del fallo, cuando lo hay (error del proveedor, del envío, etc.). */
  detail?: string
}

interface ReplyConversationRow {
  assigned_agent_id: string | null
  ai_reply_count: number
  ai_autoreply_disabled?: boolean
  ai_processing_at?: string | null
  channel: string | null
  /** Momento del ultimo cierre; separa el historial viejo del ciclo actual. */
  last_closed_at?: string | null
  last_message_text?: string | null
}

/**
 * Columnas opcionales segun migraciones aplicadas. Se prueban en orden:
 * la base de produccion tiene 072 (lock) y 150 (last_closed_at), pero
 * una instalacion vieja debe seguir respondiendo aunque le falten.
 */
const CONVERSATION_SELECT_VARIANTS: Array<{
  columns: string
  lockSupported: boolean
  cycleBoundarySupported: boolean
}> = [
  {
    columns:
      'assigned_agent_id, ai_reply_count, ai_autoreply_disabled, ai_processing_at, channel, last_closed_at, last_message_text',
    lockSupported: true,
    cycleBoundarySupported: true,
  },
  {
    columns:
      'assigned_agent_id, ai_reply_count, ai_autoreply_disabled, channel, last_closed_at, last_message_text',
    lockSupported: false,
    cycleBoundarySupported: true,
  },
  {
    columns:
      'assigned_agent_id, ai_reply_count, ai_autoreply_disabled, ai_processing_at, channel, last_message_text',
    lockSupported: true,
    cycleBoundarySupported: false,
  },
  {
    columns: 'assigned_agent_id, ai_reply_count, ai_autoreply_disabled, channel',
    lockSupported: false,
    cycleBoundarySupported: false,
  },
]

/**
 * Carga el hilo con las columnas opcionales y, si la base aun no tiene
 * la migracion 072 (`ai_processing_at`) o la 150 (`last_closed_at`),
 * reintenta con un conjunto reducido (`42703 undefined_column`). Antes
 * este SELECT fallaba y el motor lo interpretaba como "conversacion no
 * encontrada": la IA se apagaba en silencio.
 */
async function loadConversationForReply(
  db: import('@supabase/supabase-js').SupabaseClient,
  conversationId: string,
): Promise<{
  conv: ReplyConversationRow | null
  lockSupported: boolean
  cycleBoundarySupported: boolean
}> {
  let lastError: { code?: string; message?: string } | null = null

  for (const variant of CONVERSATION_SELECT_VARIANTS) {
    const result = await db
      .from('conversations')
      .select(variant.columns)
      .eq('id', conversationId)
      .maybeSingle()

    if (!result.error) {
      return {
        conv: (result.data as ReplyConversationRow | null),
        lockSupported: variant.lockSupported,
        cycleBoundarySupported: variant.cycleBoundarySupported,
      }
    }

    lastError = result.error

    if (result.error.code !== '42703') {
      console.error(
        '[ai auto-reply] conversation lookup failed:',
        result.error.message,
      )
      return { conv: null, lockSupported: true, cycleBoundarySupported: true }
    }

    if (variant === CONVERSATION_SELECT_VARIANTS[0]) {
      console.warn(
        '[ai auto-reply] conversations tiene columnas opcionales faltantes; reintento con menos columnas.',
      )
    }
  }

  console.error(
    '[ai auto-reply] conversation lookup failed:',
    lastError?.message ?? 'columnas faltantes',
  )
  return { conv: null, lockSupported: false, cycleBoundarySupported: false }
}


/**
 * Responde automáticamente (o no) a un mensaje entrante de la cuenta.
 *
 * Dos caminos:
 *   1. la cuenta tiene un agente ACTIVO → turno completo del agente
 *      (personalidad, conocimiento A2, acciones A3, avanzada A4);
 *   2. sin agente → el prompt global de `ai_configs`, como siempre.
 *
 * El agente solo atiende los canales que eligió al activarse. El
 * prompt global se conserva únicamente para WhatsApp: SMS, Instagram
 * y Facebook no respondían con IA antes de esta versión.
 *
 * Guardas del motor (comunes a ambos): no si una automatización de
 * nivel mensaje está activa, no si el hilo ya tiene humano asignado,
 * tope de respuestas por conversación, lock de 90s
 * (`ai_processing_at`) y slot atómico (`claim_ai_reply_slot`).
 */
export async function dispatchInboundToAiReply(
  args: DispatchArgs,
): Promise<AiReplyOutcome> {
  const { accountId, conversationId, contactId, configOwnerUserId } = args

  let lockSupported = true

  const skip = (reason: AiReplyReason, detail?: string): AiReplyOutcome => {
    console.info(
      `[ai auto-reply] sin respuesta (${reason}) conversacion=${conversationId}${
        detail ? ` · ${detail}` : ''
      }`,
    )
    return { replied: false, reason, detail }
  }

  try {
    const db = supabaseAdmin()

    // Notas de voz: el modelo solo ve `content_text`. Transcribimos el
    // último audio sin texto ANTES de las guardas y sin exigir que la
    // IA esté encendida: el texto también le sirve al asesor en la
    // bandeja. Es best-effort y no lanza; con un proveedor sin audio
    // devuelve null y el diagnóstico explica por qué.
    const transcription = await loadTranscriptionConfig(db, accountId)
    if (transcription) {
      await ensureAudioTranscript(db, accountId, conversationId, transcription)
    }

    const config = await loadAiConfig(db, accountId)
    if (!config) return skip('no_config')

    if (!config.autoReplyEnabled) return skip('auto_reply_disabled')

    // Imagenes: solo se adjuntan al contexto si el proveedor configurado
    // tiene vision. El OCR de comprobantes usa la misma lista.
    const visionEnabled = Boolean(visionProvider(config.provider))

    // El canal vive en la conversación, no en el mensaje: el agente
    // responde (o no) según el hilo completo.
    const loaded = await loadConversationForReply(db, conversationId)
    const conv = loaded.conv
    lockSupported = loaded.lockSupported
    const cycleBoundarySupported = loaded.cycleBoundarySupported
    if (!conv) return skip('conversation_not_found')

    // Sofía en pausa en este hilo: derivó a un humano o un asesor ya
    // respondió (ver markHandoff y send-message). Sigue en pausa hasta
    // que se cierre y el cliente vuelva a escribir (reopen lo reinicia).
    if (conv.ai_autoreply_disabled) return skip('ai_paused')

    // Horario de atencion (opcional, migracion 155): fuera de la franja
    // configurada la IA no responde. El mensaje queda en la bandeja para
    // que un asesor lo vea; el hilo no se marca como pausado ni escalado.
    if (
      config.businessHoursEnabled &&
      !isWithinBusinessHours(new Date(), {
        timezone: config.timezone,
        hours: config.businessHours,
      })
    ) {
      return skip('outside_hours')
    }

    // Limpia el lock del hilo cuando la base lo soporta. En modo legacy
    // (sin migración 072) no hay nada que limpiar.
    const clearLock = async () => {
      if (!lockSupported) return
      await db
        .from('conversations')
        .update({ ai_processing_at: null })
        .eq('id', conversationId)
    }

    // Handoff: Sofía deja de contestar, el hilo queda Escalado para
    // que un humano lo vea en la bandeja y se avisa a owner/admin/
    // agentes. Si hay reglas de asignación para el canal, el hilo se
    // asigna automaticamente al asesor que toque y ese asesor recibe
    // el aviso normal de asignacion (no un duplicado de handoff). El
    // aviso de handoff se duplica solo si ya existe uno sin leer para
    // este hilo (ver notifyAiHandoff).
    const markHandoff = async (currentMessages: ChatMessage[]) => {
      let assigneeId: string | null = null
      try {
        assigneeId = await resolveAssignmentAgent(db, {
          accountId,
          channel: conversationChannel,
        })
      } catch (assignErr) {
        console.error(
          '[ai auto-reply] no se pudo resolver la asignacion del handoff:',
          assignErr instanceof Error ? assignErr.message : assignErr,
        )
      }

      const { error: handoffErr } = await db
        .from('conversations')
        .update({
          ai_autoreply_disabled: true,
          status: 'escalated',
          ...(assigneeId ? { assigned_agent_id: assigneeId } : {}),
          ...(lockSupported ? { ai_processing_at: null } : {}),
        })
        .eq('id', conversationId)
      if (handoffErr) {
        console.error('[ai auto-reply] handoff update failed:', handoffErr.message)
      }
      await recordAiHandoffNote(db, {
        accountId,
        contactId,
        userId: configOwnerUserId,
        agentName: agent?.name ?? null,
        channel: conversationChannel,
        messages: currentMessages,
      })
      await notifyAiHandoff(db, {
        accountId,
        conversationId,
        contactId,
        agentName: agent?.name ?? null,
        channel: conversationChannel,
        lastMessageText: conv.last_message_text ?? null,
        excludeUserIds: assigneeId ? [assigneeId] : undefined,
      })

      // Hueco de conocimiento: guardar el ultimo mensaje del cliente que
      // la IA no resolvio (derivo) para revisarlo en Ajustes.
      const lastCustomerMessage = [...currentMessages]
        .reverse()
        .find((message) => message.role === 'user')
      await recordUnansweredQuestion(db, {
        accountId,
        conversationId,
        contactId,
        question:
          lastCustomerMessage?.content?.trim() ||
          (lastCustomerMessage?.images?.length ? '[Imagen adjunta]' : null),
        channel: conversationChannel,
        agentId: agent?.id ?? null,
        agentName: agent?.name ?? null,
      })
    }

    const conversationChannel = normalizeConversationChannel(conv.channel)
    const agent = await loadActiveAgent(db, accountId)

    if (agent) {
      if (!agentRespondsOn(agent, conversationChannel)) {
        return skip('channel_not_covered')
      }
    } else if (conversationChannel !== 'whatsapp') {
      // Sin agente, el prompt global mantiene su alcance histórico:
      // solo WhatsApp. Los demás canales necesitan un agente activo
      // con ese canal seleccionado.
      return skip('channel_not_covered')
    }

    const { data: autoResponders } = await db
      .from('automations')
      .select('id')
      .eq('account_id', accountId)
      .eq('is_active', true)
      .in('trigger_type', ['new_message_received', 'keyword_match'])
      .limit(1)
    if (autoResponders && autoResponders.length > 0) {
      return skip('automation_owns_messages')
    }

    // Si el último mensaje es una nota de voz que quedó sin transcribir,
    // el contexto no la incluye. Responder ahora sería contestarle al
    // mensaje anterior como si fuera el actual.
    if (await lastMessageIsUntranscribedAudio(db, conversationId)) {
      return skip('audio_not_transcribed')
    }

    if (conv.assigned_agent_id) return skip('assigned_to_human')
    if (conv.ai_reply_count >= config.autoReplyMaxPerConversation) {
      return skip('max_replies_reached')
    }

    if (lockSupported) {
      const now = Date.now()
      const processingAt = conv.ai_processing_at
        ? new Date(conv.ai_processing_at).getTime()
        : null

      if (processingAt) {
        const age = now - processingAt
        if (age < 90_000) return skip('processing_lock')
      }

      // Lock atómico optimista: dos entregas del webhook no generan dos
      // respuestas del bot sobre el mismo mensaje. Si el hilo aún no tiene
      // lock (NULL), PostgREST necesita `.is(...)`; `.eq(col, null)` genera
      // `eq.null`, que no coincide con ninguna fila y bloqueaba toda respuesta.
      const lockClaim = db
        .from('conversations')
        .update({ ai_processing_at: new Date().toISOString() })
        .eq('id', conversationId)
      const lockedQuery =
        conv.ai_processing_at != null
          ? lockClaim.eq('ai_processing_at', conv.ai_processing_at)
          : lockClaim.is('ai_processing_at', null)
      const { data: locked, error: lockErr } = await lockedQuery
        .select('id')
        .maybeSingle()
      if (lockErr || !locked) {
        if (lockErr) {
          console.error(
            '[ai auto-reply] lock update failed:',
            lockErr.message,
          )
        }
        return skip('processing_lock', lockErr?.message)
      }
    }

    // Agrupar mensajes seguidos del cliente: el lock ya esta tomado, asi
    // que los webhooks que lleguen durante la espera se saltan con
    // `processing_lock`; al despertar, el contexto incluye todos los
    // mensajes del rafago en un solo turno. Si mientras tanto un asesor
    // respondio o cerro el hilo, no se contesta.
    const debounceMs = aiReplyDebounceMs()
    if (debounceMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, debounceMs))
      const { data: fresh } = await db
        .from('conversations')
        .select('assigned_agent_id, ai_autoreply_disabled, status')
        .eq('id', conversationId)
        .maybeSingle()
      if (fresh) {
        const current = fresh as {
          assigned_agent_id?: string | null
          ai_autoreply_disabled?: boolean | null
          status?: string | null
        }
        if (current.status === 'closed') {
          await clearLock()
          return skip('conversation_closed')
        }
        if (current.ai_autoreply_disabled) {
          await clearLock()
          return skip('ai_paused')
        }
        if (current.assigned_agent_id) {
          await clearLock()
          return skip('assigned_to_human')
        }
      }
    }

    // El ultimo mensaje del hilo debe seguir siendo del cliente. Si otro
    // intento ya respondio (o un asesor intervino), no se duplica.
    const { data: latestMessage } = await db
      .from('messages')
      .select('sender_type, content_type, content_text')
      .eq('conversation_id', conversationId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    const latest = latestMessage as {
      sender_type?: string | null
      content_type?: string | null
      content_text?: string | null
    } | null
    const latestSender = latest?.sender_type
    if (latestSender && latestSender !== 'customer') {
      await clearLock()
      return skip('already_answered')
    }
    if (
      !visionEnabled &&
      latest?.content_type === 'image' &&
      !latest.content_text?.trim()
    ) {
      await clearLock()
      return skip('image_without_vision')
    }

    const messages = await buildConversationContext(
      db,
      conversationId,
      undefined,
      {
        ...(cycleBoundarySupported && conv.last_closed_at
          ? { after: conv.last_closed_at }
          : {}),
        includeImages: visionEnabled,
      },
    )
    if (messages.length === 0) {
      await clearLock()
      return skip('empty_context')
    }

    if (agent) {
      // ---------- CAMINO 1: turno del agente activo ----------
      let turn
      try {
        turn = await runAgentTurn(db, agent, messages, {
          execute: true,
          channel: conversationChannel,
          ctx: {
            conversationId,
            contactId,
            userId: configOwnerUserId,
          },
        })
      } catch (turnErr) {
        // El lock se libera en el catch de abajo (una sola vía).
        throw turnErr
      }

      if (turn.handoff || !turn.reply) {
        await sendAiReplySafe({
          accountId,
          conversationId,
          text: turn.reply,
        })
        await markHandoff(messages)
        return skip('handoff')
      }

      const { data: claimed, error: claimErr } = await db.rpc(
        'claim_ai_reply_slot',
        {
          conversation_id: conversationId,
          max_replies: config.autoReplyMaxPerConversation,
        },
      )
      if (claimErr || claimed !== true) {
        await clearLock()
        return skip('slot_not_claimed', claimErr?.message)
      }
      try {
        await sendAiReply({
          accountId,
          conversationId,
          text: turn.reply,
        })
      } catch (sendErr) {
        await releaseAiReplySlot(db, conversationId)
        throw sendErr
      }
      await clearLock()
      return { replied: true, reason: 'replied' }
    }

    // ---------- CAMINO 2: prompt global (como siempre) ----------
    const systemPrompt = buildSystemPrompt({
      userPrompt: config.systemPrompt,
      mode: 'auto_reply',
      channel: conversationChannel,
    })

    const { text, handoff } = await generateReply({
      config,
      systemPrompt,
      messages,
    })

    if (handoff || !text) {
      if (text) {
        await sendAiReply({
          accountId,
          conversationId,
          text,
        })
      }
      await markHandoff(messages)
      return skip('handoff')
    }

    const { data: claimed, error: claimErr } = await db.rpc(
      'claim_ai_reply_slot',
      {
        conversation_id: conversationId,
        max_replies: config.autoReplyMaxPerConversation,
      },
    )
    if (claimErr || claimed !== true) {
      await clearLock()
      return skip('slot_not_claimed', claimErr?.message)
    }

    try {
      await sendAiReply({
        accountId,
        conversationId,
        text,
      })
    } catch (sendErr) {
      await releaseAiReplySlot(db, conversationId)
      throw sendErr
    }

    await clearLock()
    return { replied: true, reason: 'replied' }
  } catch (err) {
    console.error('[ai auto-reply] dispatch failed:', err)
    try {
      const db = supabaseAdmin()
      if (lockSupported) {
        await db
          .from('conversations')
          .update({ ai_processing_at: null })
          .eq('id', conversationId)
      }
    } catch {}
    return {
      replied: false,
      reason: 'error',
      detail: err instanceof Error ? err.message : String(err),
    }
  }
}

/**
 * Devuelve el turno cuando el envío falla.
 *
 * `claim_ai_reply_slot` sube el contador ANTES de enviar. Si el envío
 * revienta (token vencido, número bloqueado, Evolution caído), el hilo
 * gastaba un turno sin que el cliente hubiera recibido nada; tras unos
 * cuantos fallos el bot quedaba mudo para siempre aunque el canal se
 * arreglara. Aquí se deshace ese incremento.
 *
 * El lock de `ai_processing_at` serializa los despachos por hilo, así
 * que leer y restar no compite con otro intento de la misma
 * conversación.
 */
async function releaseAiReplySlot(
  db: import('@supabase/supabase-js').SupabaseClient,
  conversationId: string,
): Promise<void> {
  try {
    const { data } = await db
      .from('conversations')
      .select('ai_reply_count')
      .eq('id', conversationId)
      .maybeSingle()

    const current = (data as { ai_reply_count?: number } | null)?.ai_reply_count
    if (typeof current !== 'number' || current <= 0) return

    await db
      .from('conversations')
      .update({ ai_reply_count: current - 1 })
      .eq('id', conversationId)
  } catch (err) {
    // Best-effort: si esto falla, el comportamiento es el anterior.
    console.error(
      '[ai auto-reply] no se pudo devolver el turno del bot:',
      err instanceof Error ? err.message : err,
    )
  }
}

/**
 * Envía la respuesta por el canal real del hilo (WhatsApp, SMS,
 * Instagram o Facebook) y la firma como `bot`. Usa el mismo núcleo que
 * la bandeja, así respeta la línea de WhatsApp del hilo, Evolution,
 * credenciales y persistencia.
 */
async function sendAiReply(args: {
  accountId: string
  conversationId: string
  text: string
}): Promise<void> {
  await sendMessageToConversation(supabaseAdmin(), args.accountId, {
    conversationId: args.conversationId,
    messageType: 'text',
    contentText: args.text,
    senderId: null,
    senderType: 'bot',
  })
}

async function sendAiReplySafe(args: {
  accountId: string
  conversationId: string
  text: string | null | undefined
}): Promise<void> {
  if (!args.text) return
  await sendAiReply({
    accountId: args.accountId,
    conversationId: args.conversationId,
    text: args.text,
  })
}
