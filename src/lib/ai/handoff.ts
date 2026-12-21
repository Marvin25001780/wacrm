import type { SupabaseClient } from '@supabase/supabase-js'

// ============================================================
// Aviso interno cuando el agente de IA deriva a un humano.
//
// El handoff de Sofia (o del prompt global) marca el hilo como
// `escalated` y deja de contestar. Hasta ahora nadie se enteraba:
// no habia notificacion ni asignacion. Este helper crea una fila en
// `notifications` (tipo `ai_handoff`) para cada owner/admin/agente
// activo de la cuenta, con el contacto, el canal y el ultimo mensaje
// del cliente, para que al hacer clic abra `/inbox?c=<id>`.
//
// Vive aparte del dispatcher para poder probarlo sin levantar todo
// el motor. Nunca lanza: un fallo al avisar no debe tumbar el handoff.
// ============================================================

const NOTIFICATION_TYPE = 'ai_handoff'

const CHANNEL_LABEL: Record<string, string> = {
  whatsapp: 'WhatsApp',
  sms: 'SMS',
  webchat: 'Webchat',
  instagram: 'Instagram',
  facebook: 'Facebook',
}

/** Roles que atienden conversaciones. `viewer` solo lee. */
const RECIPIENT_ROLES = ['owner', 'admin', 'agent']

const MAX_PREVIEW = 140
const MAX_BODY = 240

export interface AiHandoffNotificationInput {
  accountId: string
  conversationId: string
  contactId: string
  /** Nombre del agente que hace handoff ("Sofia"). Si falta, usa un texto generico. */
  agentName?: string | null
  /** Canal del hilo (whatsapp, sms, webchat, ...). */
  channel?: string | null
  /** Ultimo mensaje del cliente para dar contexto en la notificacion. */
  lastMessageText?: string | null
  /** Usuarios que no deben recibir el aviso (p. ej. el asesor ya asignado). */
  excludeUserIds?: string[] | null
}

function clean(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text
  return `${text.slice(0, Math.max(0, max - 1)).trimEnd()}…`
}

export async function notifyAiHandoff(
  db: SupabaseClient,
  input: AiHandoffNotificationInput,
): Promise<number> {
  try {
    // 1. Evitar duplicados mientras la conversacion siga sin atender:
    //    si ya hay un aviso sin leer de handoff para este hilo, no se
    //    vuelve a notificar en cada mensaje nuevo del cliente.
    const { data: existing, error: existingErr } = await db
      .from('notifications')
      .select('id')
      .eq('account_id', input.accountId)
      .eq('conversation_id', input.conversationId)
      .eq('type', NOTIFICATION_TYPE)
      .is('read_at', null)
      .limit(1)

    if (existingErr) {
      console.warn(
        '[ai handoff] no se pudo comprobar avisos previos:',
        existingErr.message,
      )
    } else if (Array.isArray(existing) && existing.length > 0) {
      return 0
    }

    // 2. Destinatarios: owner, admin y agentes de la cuenta.
    const { data: members, error: membersErr } = await db
      .from('account_members')
      .select('user_id, role')
      .eq('account_id', input.accountId)
      .in('role', RECIPIENT_ROLES)

    if (membersErr) {
      console.error('[ai handoff] no se pudieron leer los miembros:', membersErr.message)
      return 0
    }

    const excluded = new Set(
      (input.excludeUserIds ?? []).map((value) => clean(value)).filter(Boolean),
    )
    const recipients: string[] = []
    for (const row of (members ?? []) as { user_id?: unknown; role?: unknown }[]) {
      const userId = clean(row.user_id)
      if (!userId) continue
      if (typeof row.role === 'string' && !RECIPIENT_ROLES.includes(row.role)) continue
      if (excluded.has(userId)) continue
      if (!recipients.includes(userId)) recipients.push(userId)
    }
    if (recipients.length === 0) return 0

    // 3. Nombre del contacto para el cuerpo del aviso.
    let contactLabel = 'Contacto'
    const { data: contact, error: contactErr } = await db
      .from('contacts')
      .select('name, phone')
      .eq('id', input.contactId)
      .maybeSingle()
    if (contactErr) {
      console.warn('[ai handoff] no se pudo leer el contacto:', contactErr.message)
    } else if (contact) {
      const row = contact as { name?: unknown; phone?: unknown }
      contactLabel = clean(row.name) || clean(row.phone) || contactLabel
    }

    // 4. Armar titulo y cuerpo.
    const agentName = clean(input.agentName)
    const title = agentName
      ? `${agentName} necesita ayuda`
      : 'El asistente de IA necesita ayuda'

    const channelLabel =
      CHANNEL_LABEL[clean(input.channel).toLowerCase()] || clean(input.channel) || ''
    const preview = truncate(clean(input.lastMessageText), MAX_PREVIEW)
    const bodyParts = [channelLabel, contactLabel, preview ? `«${preview}»` : ''].filter(Boolean)
    const body = truncate(bodyParts.join(' · '), MAX_BODY)

    const rows = recipients.map((userId) => ({
      account_id: input.accountId,
      user_id: userId,
      type: NOTIFICATION_TYPE,
      conversation_id: input.conversationId,
      contact_id: input.contactId,
      actor_user_id: null,
      title,
      body,
    }))

    const { error: insertErr } = await db.from('notifications').insert(rows)
    if (insertErr) {
      console.error('[ai handoff] no se pudo crear la notificacion:', insertErr.message)
      return 0
    }
    return rows.length
  } catch (err) {
    console.error(
      '[ai handoff] fallo inesperado al notificar:',
      err instanceof Error ? err.message : err,
    )
    return 0
  }
}

export interface AiHandoffNoteInput {
  accountId: string
  contactId: string
  /** Usuario dueno de la nota (el creador del agente / config). */
  userId?: string | null
  agentName?: string | null
  channel?: string | null
  /** Ultimos turnos de la conversacion (ya en orden cronologico). */
  messages: ReadonlyArray<{ role: string; content: string }>
}

const NOTE_MAX = 2000

/**
 * Deja en `contact_notes` un resumen determinista de la conversacion
 * para el asesor humano que recibe el handoff (visible en la ficha del
 * contacto). No llama al modelo ni inventa datos: copia los ultimos
 * mensajes reales. Best-effort: nunca lanza.
 */
export async function recordAiHandoffNote(
  db: SupabaseClient,
  input: AiHandoffNoteInput,
): Promise<boolean> {
  try {
    const userId = clean(input.userId)
    if (!userId) return false

    const agentName = clean(input.agentName)
    const channelLabel =
      CHANNEL_LABEL[clean(input.channel).toLowerCase()] || clean(input.channel)
    const header = [
      agentName
        ? `Derivacion de ${agentName} a un asesor`
        : 'Derivacion de la IA a un asesor',
      channelLabel ? `(${channelLabel})` : '',
    ]
      .filter(Boolean)
      .join(' ')

    const lines: string[] = [header]
    const recent = input.messages
      .filter((m) => clean(m.content))
      .slice(-8)
    for (const message of recent) {
      const who =
        message.role === 'user' ? 'Cliente' : agentName || 'Asistente'
      const content = clean(message.content).replace(/\s+/g, ' ')
      lines.push(`${who}: ${truncate(content, 280)}`)
    }

    const note = truncate(lines.join('\n'), NOTE_MAX)
    const { error } = await db.from('contact_notes').insert({
      account_id: input.accountId,
      contact_id: input.contactId,
      user_id: userId,
      note_text: note,
    })
    if (error) {
      console.error(
        '[ai handoff] no se pudo guardar la nota de contexto:',
        error.message,
      )
      return false
    }
    return true
  } catch (err) {
    console.error(
      '[ai handoff] fallo inesperado al guardar la nota:',
      err instanceof Error ? err.message : err,
    )
    return false
  }
}
