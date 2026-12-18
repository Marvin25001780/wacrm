import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { dispatchInboundToAiReply } from '@/lib/ai/auto-reply'
import { parseSmsConfigRow, type SmsConfigRow } from '@/lib/sms/config'
import { fetchReceivedSms } from '@/lib/sms/provider'
import { syncInboundSms } from '@/lib/sms/persist'
import { resolveAuditUserId } from '@/lib/api/v1/contacts'

export const maxDuration = 60

/**
 * GET /api/sms/cron
 *
 * Drains newly received SMS from every account's textbee device into
 * the CRM (`messages.channel = 'sms'`) so inbound texts land in the
 * shared inbox and the metrics widget even when nobody has the SMS
 * page open. The dashboard's own polling keeps the live feed fresh;
 * this is the gap-filler for a scheduled pinger.
 *
 * Meant to be hit on a schedule (Vercel Cron / external pinger) —
 * requires a shared secret via the `x-cron-secret` header matching
 * `AUTOMATION_CRON_SECRET`, the same contract as the other crons.
 */
export async function GET(request: Request) {
  const expected = process.env.AUTOMATION_CRON_SECRET
  if (!expected) {
    return NextResponse.json({ error: 'cron not configured' }, { status: 503 })
  }
  const supplied = request.headers.get('x-cron-secret')
  if (supplied !== expected) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const admin = supabaseAdmin()
  const { data: configs, error } = await admin
    .from('sms_config')
    .select('*')
  if (error) {
    console.error('[sms/cron] config fetch error:', error)
    return NextResponse.json({ error: 'Error' }, { status: 500 })
  }

  let accounts = 0
  let stored = 0
  let skipped = 0

  for (const cfg of (configs ?? []) as SmsConfigRow[]) {
    const accountId = cfg.account_id as string
    const config = parseSmsConfigRow(cfg)
    if (!config) continue

    const result = await fetchReceivedSms(config)
    if (!result.ok || result.data.length === 0) continue

    let userId: string
    try {
      userId = await resolveAuditUserId(admin, accountId)
    } catch (err) {
      console.error(
        '[sms/cron] audit user unresolved for',
        accountId,
        err instanceof Error ? err.message : err,
      )
      continue
    }

    const out = await syncInboundSms(admin, accountId, userId, result.data)
    accounts++
    stored += out.stored
    skipped += out.skipped

    // Mismo motor que WhatsApp e Instagram/Facebook. El agente decide
    // si este canal está entre los que eligió al activarse.
    for (const inbound of out.storedMessages) {
      if (!inbound.text.trim()) continue
      try {
        await dispatchInboundToAiReply({
          accountId,
          conversationId: inbound.conversationId,
          contactId: inbound.contactId,
          configOwnerUserId: userId,
        })
      } catch (err) {
        console.error('[sms/cron] ai auto-reply failed:', err)
      }
    }
  }

  return NextResponse.json({ accounts, stored, skipped })
}
