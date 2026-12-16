import { createHmac, timingSafeEqual } from 'node:crypto'
import { after, NextResponse } from 'next/server'

import { supabaseAdmin } from '@/lib/automations/admin-client'
import { resolveAuditUserId } from '@/lib/api/v1/contacts'
import { dispatchInboundToAiReply } from '@/lib/ai/auto-reply'
import { syncInboundSms } from '@/lib/sms/persist'

export const maxDuration = 60

/**
 * POST /api/sms/webhook
 *
 * Webhook de textbee para SMS entrantes (`MESSAGE_RECEIVED`). Es la vía
 * en tiempo real para que una respuesta del cliente caiga en la bandeja
 * sin depender de que alguien tenga abierta la página de SMS.
 *
 * Seguridad: textbee firma cada entrega con
 *   X-Textbee-Signature: t=<unix>,v1=<hex HMAC-SHA256 de "t.<body>">
 * usando el secreto de la suscripción (`TEXTBEE_WEBHOOK_SECRET`). Se
 * verifica sobre el cuerpo crudo y se rechazan entregas de más de 5 min.
 *
 * Sin el secreto configurado la ruta responde 503: es preferible que
 * textbee reintente a que acepte eventos sin firma.
 */
export async function POST(request: Request) {
  const secret = process.env.TEXTBEE_WEBHOOK_SECRET
  if (!secret) {
    console.error('[sms/webhook] TEXTBEE_WEBHOOK_SECRET no está configurado')
    return NextResponse.json(
      { error: 'webhook not configured' },
      { status: 503 },
    )
  }

  const rawBody = await request.text()
  const signature = request.headers.get('x-textbee-signature')
  if (!verifySignature(rawBody, signature, secret)) {
    console.warn('[sms/webhook] firma inválida')
    return NextResponse.json({ error: 'invalid signature' }, { status: 401 })
  }

  let event: Record<string, unknown> | null = null
  try {
    const parsed = JSON.parse(rawBody)
    event = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null
  } catch {
    return NextResponse.json({ error: 'invalid json' }, { status: 400 })
  }
  if (!event) {
    return NextResponse.json({ error: 'invalid body' }, { status: 400 })
  }

  // Solo nos interesa el mensaje entrante; los estados de entrega
  // (SENT/DELIVERED/FAILED) se aceptan y se ignoran por ahora.
  if (event.webhookEvent !== 'MESSAGE_RECEIVED') {
    return NextResponse.json({ ok: true, ignored: true })
  }

  const deviceId = typeof event.deviceId === 'string' ? event.deviceId : ''
  if (!deviceId) {
    return NextResponse.json({ ok: true, ignored: true })
  }

  const admin = supabaseAdmin()
  const { data: config, error: configError } = await admin
    .from('sms_config')
    .select('account_id, created_by')
    .eq('device_id', deviceId)
    .limit(1)
    .maybeSingle()

  if (configError) {
    console.error('[sms/webhook] config lookup failed:', configError.message)
    return NextResponse.json({ error: 'config lookup failed' }, { status: 500 })
  }
  if (!config) {
    // Puede ser el dispositivo de otra integración textbee. 200 para que
    // textbee no reintente un evento que este proyecto nunca procesará.
    console.warn('[sms/webhook] dispositivo sin cuenta:', deviceId)
    return NextResponse.json({ ok: true, ignored: true })
  }

  const accountId = config.account_id as string
  let userId = (config.created_by as string | null) ?? null
  if (!userId) {
    try {
      userId = await resolveAuditUserId(admin, accountId)
    } catch (err) {
      console.error(
        '[sms/webhook] audit user unresolved:',
        err instanceof Error ? err.message : err,
      )
      return NextResponse.json({ error: 'audit user unresolved' }, { status: 500 })
    }
  }

  const out = await syncInboundSms(admin, accountId, userId, [event])

  if (out.storedMessages.length > 0) {
    // La respuesta de IA (si el canal la tiene activada) corre después
    // de responder, para no retrasar la entrega del webhook.
    after(async () => {
      for (const inbound of out.storedMessages) {
        if (!inbound.text.trim()) continue
        try {
          await dispatchInboundToAiReply({
            accountId,
            conversationId: inbound.conversationId,
            contactId: inbound.contactId,
            configOwnerUserId: userId as string,
          })
        } catch (err) {
          console.error(
            '[sms/webhook] ai auto-reply failed:',
            err instanceof Error ? err.message : err,
          )
        }
      }
    })
  }

  return NextResponse.json({ ok: true, stored: out.stored, skipped: out.skipped })
}

/**
 * Verifica la firma con marca de tiempo de textbee.
 * Formato: `t=<unix seconds>,v1=<hex>`; HMAC-SHA256 de `"<t>.<raw body>"`.
 */
function verifySignature(
  rawBody: string,
  header: string | null,
  secret: string,
): boolean {
  if (!header) return false

  const parts: Record<string, string> = {}
  for (const part of header.split(',')) {
    const index = part.indexOf('=')
    if (index === -1) continue
    parts[part.slice(0, index).trim()] = part.slice(index + 1).trim()
  }

  const timestamp = Number(parts.t)
  if (!Number.isFinite(timestamp)) return false
  if (Math.abs(Date.now() / 1000 - timestamp) > 300) return false

  const expected = Buffer.from(
    createHmac('sha256', secret).update(`${parts.t}.${rawBody}`).digest('hex'),
  )
  const given = Buffer.from(parts.v1 ?? '')
  return given.length === expected.length && timingSafeEqual(given, expected)
}
