import { after, NextResponse } from 'next/server'
import { createHmac, timingSafeEqual } from 'node:crypto'

import { supabaseAdmin } from '@/lib/automations/admin-client'
import { resolveAuditUserId } from '@/lib/api/v1/contacts'
import { dispatchInboundToAiReply } from '@/lib/ai/auto-reply'
import { syncInboundSms, type StoredInboundSms } from '@/lib/sms/persist'
import {
  parseSmsConfigRow,
  smsProviderOf,
  type SmsConfigRow,
  type SmsgateSmsConfig,
} from '@/lib/sms/config'
import { verifySmsgateSignature } from '@/lib/sms/webhook-signature'

export const maxDuration = 60

/**
 * POST /api/sms/webhook
 *
 * One endpoint for both supported SMS providers:
 *
 * - TextBee (legacy): `webhookEvent === 'MESSAGE_RECEIVED'` signed with
 *   `X-Textbee-Signature: t=<unix>,v1=<hex HMAC-SHA256("t.<body>")>`
 *   using `TEXTBEE_WEBHOOK_SECRET`.
 * - SMS Gateway for Android: `event` in `{ sms:received,
 *   sms:batch:received, sms:sent, sms:delivered, sms:failed,
 *   sms:cancelled, ... }`, signed with `X-Signature` / `X-Timestamp`
 *   (HMAC-SHA256 over `rawBody + timestamp` using the account's encrypted
 *   webhook signing key).
 *
 * Incoming SMS are copied to `messages` (channel `sms`), de-duplicated on
 * the gateway message id, and the AI auto-reply runs after the webhook
 * response so delivery is never delayed.
 */
export async function POST(request: Request) {
  const rawBody = await request.text()
  let parsed: unknown
  try {
    parsed = JSON.parse(rawBody)
  } catch {
    return NextResponse.json({ error: 'invalid json' }, { status: 400 })
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return NextResponse.json({ error: 'invalid body' }, { status: 400 })
  }
  const body = parsed as Record<string, unknown>

  const looksLikeSmsgate =
    request.headers.has('x-signature') ||
    request.headers.has('x-timestamp') ||
    typeof body.event === 'string'

  if (looksLikeSmsgate) {
    return handleSmsgate(request, rawBody, body)
  }
  return handleTextbee(request, rawBody, body)
}

// ------------------------------------------------------------------
// SMS Gateway for Android
// ------------------------------------------------------------------

const SMSGATE_STATUS_BY_EVENT: Record<string, string> = {
  'sms:sent': 'sent',
  'sms:delivered': 'delivered',
  'sms:failed': 'failed',
  'sms:cancelled': 'failed',
}

async function handleSmsgate(
  request: Request,
  rawBody: string,
  body: Record<string, unknown>,
) {
  const eventName = typeof body.event === 'string' ? body.event : ''
  const deviceId = asString(body.deviceId)
  if (!deviceId) {
    return NextResponse.json({ error: 'missing device id' }, { status: 400 })
  }

  const admin = supabaseAdmin()
  const { data: rows, error: configError } = await admin
    .from('sms_config')
    .select('*')
    .eq('device_id', deviceId)
  if (configError) {
    console.error('[sms/webhook] config lookup failed:', configError.message)
    return NextResponse.json({ error: 'config lookup failed' }, { status: 500 })
  }

  const candidates = ((rows ?? []) as SmsConfigRow[]).filter(
    (row) => smsProviderOf(row) === 'smsgate',
  )
  if (candidates.length === 0) {
    // Unknown device (or another integration): 200 so the gateway does not
    // retry an event this project will never process.
    console.warn('[sms/webhook] dispositivo SMS Gateway sin cuenta:', deviceId)
    return NextResponse.json({ ok: true, ignored: true })
  }

  const signature = request.headers.get('x-signature')
  const timestamp = request.headers.get('x-timestamp')

  let matched: { row: SmsConfigRow; config: SmsgateSmsConfig } | null = null
  let brokenSecret = false
  for (const row of candidates) {
    const config = parseSmsConfigRow(row)
    if (!config || config.provider !== 'smsgate') {
      brokenSecret = true
      continue
    }
    if (
      verifySmsgateSignature(rawBody, signature, timestamp, config.webhookSecret)
    ) {
      matched = { row, config }
      break
    }
  }

  if (!matched) {
    if (brokenSecret) {
      console.error(
        '[sms/webhook] signing key de SMS Gateway ausente o ilegible para',
        deviceId,
      )
      return NextResponse.json(
        { error: 'webhook secret not configured' },
        { status: 503 },
      )
    }
    console.warn('[sms/webhook] firma inválida (SMS Gateway)')
    return NextResponse.json({ error: 'invalid signature' }, { status: 401 })
  }

  const accountId = asString(matched.row.account_id)
  let userId = asString(matched.row.created_by) || null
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

  if (
    eventName === 'sms:received' ||
    eventName === 'sms:batch:received'
  ) {
    const incoming = extractSmsgateReceivedMessages(
      body.payload,
      eventName,
    )
    if (incoming.length === 0) {
      return NextResponse.json({ ok: true, stored: 0, skipped: 0 })
    }
    const out = await syncInboundSms(admin, accountId, userId, incoming)
    scheduleAiReplies(accountId, userId, out.storedMessages)
    return NextResponse.json({
      ok: true,
      stored: out.stored,
      skipped: out.skipped,
    })
  }

  const status = SMSGATE_STATUS_BY_EVENT[eventName]
  if (status) {
    const payloads = collectSmsgatePayloadObjects(body.payload)
    const ids = Array.from(
      new Set(payloads.map((payload) => asString(payload.messageId)).filter(Boolean)),
    )
    if (ids.length > 0) {
      const { error: updateError } = await admin
        .from('messages')
        .update({ status })
        .in('message_id', ids)
        .eq('channel', 'sms')
      if (updateError) {
        console.error('[sms/webhook] status update failed:', updateError.message)
      }
    }
    return NextResponse.json({ ok: true, updated: ids.length, status })
  }

  // system:ping, app:started, MMS/data events, etc.: signature is valid
  // but the CRM has nothing to update.
  return NextResponse.json({ ok: true, ignored: true })
}

function extractSmsgateReceivedMessages(
  payload: unknown,
  eventName: string,
): unknown[] {
  if (Array.isArray(payload)) return payload
  if (!payload || typeof payload !== 'object') return []
  const obj = payload as Record<string, unknown>
  if (Array.isArray(obj.messages)) return obj.messages
  if (eventName === 'sms:batch:received') return []
  return [payload]
}

function collectSmsgatePayloadObjects(payload: unknown): Record<string, unknown>[] {
  if (Array.isArray(payload)) {
    return payload.filter(isRecord)
  }
  if (!isRecord(payload)) return []
  if (Array.isArray(payload.messages)) {
    return payload.messages.filter(isRecord)
  }
  return [payload]
}

// ------------------------------------------------------------------
// TextBee (legacy)
// ------------------------------------------------------------------

async function handleTextbee(
  request: Request,
  rawBody: string,
  event: Record<string, unknown>,
) {
  const secret = process.env.TEXTBEE_WEBHOOK_SECRET
  if (!secret) {
    console.error('[sms/webhook] TEXTBEE_WEBHOOK_SECRET no está configurado')
    return NextResponse.json(
      { error: 'webhook not configured' },
      { status: 503 },
    )
  }

  const signature = request.headers.get('x-textbee-signature')
  if (!verifyTextbeeSignature(rawBody, signature, secret)) {
    console.warn('[sms/webhook] firma inválida')
    return NextResponse.json({ error: 'invalid signature' }, { status: 401 })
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
  scheduleAiReplies(accountId, userId, out.storedMessages)

  return NextResponse.json({ ok: true, stored: out.stored, skipped: out.skipped })
}

// ------------------------------------------------------------------
// Shared helpers
// ------------------------------------------------------------------

function scheduleAiReplies(
  accountId: string,
  userId: string,
  storedMessages: StoredInboundSms[],
) {
  if (storedMessages.length === 0) return
  after(async () => {
    for (const inbound of storedMessages) {
      if (!inbound.text.trim()) continue
      try {
        await dispatchInboundToAiReply({
          accountId,
          conversationId: inbound.conversationId,
          contactId: inbound.contactId,
          configOwnerUserId: userId,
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

function asString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Verifica la firma con marca de tiempo de textbee.
 * Formato: `t=<unix seconds>,v1=<hex>`; HMAC-SHA256 de `"<t>.<raw body>"`.
 */
function verifyTextbeeSignature(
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
