import { NextResponse } from 'next/server'
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'
import { rateLimitResponse, RATE_LIMITS } from "@/lib/rate-limit";
import { checkDistributedRateLimit } from "@/lib/rate-limit-distributed";
import { loadSmsConfig } from '@/lib/sms/config'
import { sendSms } from '@/lib/sms/provider'
import { recordOutboundSms, extractGatewayMessageId } from '@/lib/sms/persist'
import { toSmsE164 } from '@/lib/sms/phone'

/**
 * POST /api/sms/send
 *
 * Sends a single SMS through the account's configured textbee device.
 * Credentials are loaded and decrypted server-side — the client never
 * sends (or sees) them.
 *
 * Two ways to target the message:
 *   - `{ to, message }`              envío rápido (ficha del deudor / SMS)
 *   - `{ conversation_id, message }` responder dentro de un hilo SMS de
 *                                    la bandeja (el teléfono sale del
 *                                    contacto del hilo, no del cliente)
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await getCurrentAccount()

    const limit = await checkDistributedRateLimit(`sms-send:${userId}`, RATE_LIMITS.smsSend)
    if (!limit.success) return rateLimitResponse(limit)

    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid request body' }, { status: 400 })
    }

    const message = typeof body.message === 'string' ? body.message.trim() : ''
    const conversationId =
      typeof body.conversation_id === 'string' ? body.conversation_id.trim() : ''
    const replyToMessageId =
      typeof body.reply_to_message_id === 'string'
        ? body.reply_to_message_id.trim()
        : ''

    if (!message) {
      return NextResponse.json(
        { error: 'El mensaje no puede estar vacío.' },
        { status: 400 },
      )
    }

    // Hilo de la bandeja: el destinatario se lee del contacto, así el
    // cliente no puede enviar a otro número metiéndose en un hilo ajeno.
    let to =
      typeof body.to === 'string' ? toSmsE164(body.to) : null

    if (conversationId) {
      const { data: conversation, error: convError } = await supabase
        .from('conversations')
        .select('id, account_id, channel, external_contact_id, contact:contacts(phone)')
        .eq('id', conversationId)
        .eq('account_id', accountId)
        .maybeSingle()

      if (convError || !conversation) {
        return NextResponse.json(
          { error: 'Conversación no encontrada.' },
          { status: 404 },
        )
      }
      if (conversation.channel !== 'sms') {
        return NextResponse.json(
          { error: 'Esa conversación no es de SMS.' },
          { status: 400 },
        )
      }

      const contact = conversation.contact as { phone?: string | null } | null
      to =
        toSmsE164(contact?.phone ?? null) ??
        toSmsE164(
          typeof conversation.external_contact_id === 'string'
            ? conversation.external_contact_id
            : null,
        )
      if (!to) {
        const shown = contact?.phone || conversation.external_contact_id
        return NextResponse.json(
          {
            error: shown
              ? `El teléfono del contacto (${shown}) no es válido para SMS. Corrígelo en la ficha.`
              : 'El contacto del hilo no tiene un teléfono válido para SMS. Corrígelo en la ficha.',
          },
          { status: 400 },
        )
      }
    }

    if (!to) {
      return NextResponse.json(
        {
          error:
            'Escribe un destinatario válido o abre el hilo SMS del contacto. Ejemplo: +58 414 1234567.',
        },
        { status: 400 },
      )
    }

    const config = await loadSmsConfig(supabase, accountId)
    if (!config) {
      return NextResponse.json(
        {
          error:
            'SMS no está configurado. Un administrador debe conectar un proveedor en Configuración de SMS.',
        },
        { status: 400 },
      )
    }

    const result = await sendSms(config, to, message)
    if (!result.ok) {
      console.error('sms send error:', result.status, result.error)
      // El texto del gateway es útil para el agente (dispositivo apagado,
      // sin saldo, SIM sin servicio); no se inventa un "enviado".
      const detail = result.error ? ` ${result.error}` : ''
      return NextResponse.json(
        { error: `No se pudo enviar el SMS.${detail}` },
        { status: 502 },
      )
    }

    // Record the send in the CRM so SMS shows up in the inbox and in
    // the "Mensajería por canal" metrics. Best-effort: the SMS already
    // went out, so a DB hiccup must not turn a success into an error.
    try {
      await recordOutboundSms(
        supabase,
        accountId,
        userId,
        to,
        message,
        extractGatewayMessageId(result.data),
        {
          conversationId: conversationId || null,
          replyToMessageId: replyToMessageId || null,
        },
      )
    } catch (persistErr) {
      console.error(
        '[sms/send] persist failed:',
        persistErr instanceof Error ? persistErr.message : persistErr,
      )
    }

    return NextResponse.json({ success: true, to, data: result.data })
  } catch (err) {
    return toErrorResponse(err)
  }
}
