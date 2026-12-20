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

    const recipients: string[] = []
    for (const row of (members ?? []) as { user_id?: unknown; role?: unknown }[]) {
      const userId = clean(row.user_id)
      if (!userId) continue
      if (typeof row.role === 'string' && !RECIPIENT_ROLES.includes(row.role)) continue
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
