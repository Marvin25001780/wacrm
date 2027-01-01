import { NextResponse } from 'next/server'
import {
  getCurrentAccount,
  requireRole,
  toErrorResponse,
} from '@/lib/auth/account'
import { rateLimitResponse, RATE_LIMITS } from "@/lib/rate-limit";
import { checkDistributedRateLimit } from "@/lib/rate-limit-distributed";
import { encrypt, decrypt } from '@/lib/whatsapp/encryption'
import { validateAiCredentials } from '@/lib/ai/validate'
import { AiError, type AiProvider } from '@/lib/ai/types'
import {
  normalizeBusinessHours,
  normalizeTimezone,
} from '@/lib/ai/business-hours'

const BASE_SELECT =
  'provider, model, fallback_model, system_prompt, is_active, auto_reply_enabled, auto_reply_max_per_conversation, api_key'
// Migración 155: columnas opcionales del horario de atención.
const SELECT_WITH_SCHEDULE = `${BASE_SELECT}, business_hours_enabled, timezone, business_hours`

function bad(message: string) {
  return NextResponse.json({ error: message }, { status: 400 })
}

/**
 * GET /api/ai/config
 *
 * Any member may read the config so the inbox/settings can reflect
 * whether AI is set up. The encrypted key is NEVER returned — only a
 * `has_key` flag; the settings form shows a masked placeholder.
 */
export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount()

    // `api_key` is selected only to derive `has_key` — it is stripped
    // out below and never returned to the client. Si la base aún no
    // tiene la migración 155 (horario), se reintenta sin esas columnas.
    let data: Record<string, unknown> | null = null
    let error: { code?: string; message?: string } | null = null

    const primary = await supabase
      .from('ai_configs')
      .select(SELECT_WITH_SCHEDULE)
      .eq('account_id', accountId)
      .maybeSingle()
    data = (primary.data as Record<string, unknown> | null) ?? null
    error = primary.error

    if (error?.code === '42703') {
      const legacy = await supabase
        .from('ai_configs')
        .select(BASE_SELECT)
        .eq('account_id', accountId)
        .maybeSingle()
      data = (legacy.data as Record<string, unknown> | null) ?? null
      error = legacy.error
    }

    if (error) {
      console.error('[ai/config GET] fetch error:', error)
      return NextResponse.json(
        { error: 'Failed to load AI configuration' },
        { status: 500 },
      )
    }

    if (!data) return NextResponse.json({ configured: false })
    const {
      api_key,
      business_hours_enabled,
      timezone,
      business_hours,
      ...safe
    } = data
    return NextResponse.json({
      configured: true,
      has_key: !!api_key,
      ...safe,
      business_hours_enabled: business_hours_enabled === true,
      timezone: normalizeTimezone(timezone),
      business_hours: normalizeBusinessHours(business_hours),
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/**
 * POST /api/ai/config  (admin+)
 *
 * Upsert the account's AI config. Validates the key with the provider
 * before persisting (mirrors the WhatsApp config verifying with Meta
 * first), then stores the key AES-256-GCM-encrypted. When `api_key` is
 * omitted the existing stored key is reused (the form sends it only
 * when the user re-enters it).
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')

    const limit = await checkDistributedRateLimit(`ai-config:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object') return bad('Invalid request body')

    const provider = body.provider as AiProvider
    if (
      provider !== 'openai' &&
      provider !== 'anthropic' &&
      provider !== 'gemini' &&
      provider !== 'deepseek' &&
      provider !== 'groq'
    ) {
      return bad(
        'provider must be "openai", "anthropic", "gemini", "deepseek", or "groq"',
      )
    }
    const model = typeof body.model === 'string' ? body.model.trim() : ''
    if (!model) return bad('model is required')

    const fallbackModel =
      typeof body.fallback_model === 'string' && body.fallback_model.trim()
        ? body.fallback_model.trim()
        : null

    const systemPrompt =
      typeof body.system_prompt === 'string' && body.system_prompt.trim()
        ? body.system_prompt.trim()
        : null
    const isActive = body.is_active === true
    const autoReplyEnabled = body.auto_reply_enabled === true

    let maxPer = Number(body.auto_reply_max_per_conversation)
    if (!Number.isFinite(maxPer)) maxPer = 3
    maxPer = Math.min(20, Math.max(1, Math.floor(maxPer)))

    // Horario de atención (migración 155). Se normaliza en servidor: no
    // se confía en la forma que mande el cliente.
    const businessHoursEnabled = body.business_hours_enabled === true
    const timezone = normalizeTimezone(body.timezone)
    const businessHours = normalizeBusinessHours(body.business_hours)

    const rawKey = typeof body.api_key === 'string' ? body.api_key.trim() : ''

    // Reuse the stored key when the form didn't send a fresh one.
    const { data: existing } = await supabase
      .from('ai_configs')
      .select('id, provider, model, api_key')
      .eq('account_id', accountId)
      .maybeSingle()

    let apiKeyPlain: string
    if (rawKey) {
      apiKeyPlain = rawKey
    } else if (existing?.api_key) {
      try {
        apiKeyPlain = decrypt(existing.api_key)
      } catch {
        return bad('Stored API key could not be decrypted — re-enter your key.')
      }
    } else {
      return bad('api_key is required')
    }

    // Only spend a provider round-trip when the credentials that affect
    // reachability actually changed. A save that just flips a toggle or
    // edits the system prompt on an existing, already-validated config
    // skips the call — no wasted token/latency on the account's key.
    const credentialsChanged =
      !existing ||
      rawKey !== '' ||
      provider !== existing.provider ||
      model !== existing.model

    if (credentialsChanged) {
      try {
        await validateAiCredentials({
          provider,
          model,
          apiKey: apiKeyPlain,
          systemPrompt,
          isActive,
          autoReplyEnabled,
          autoReplyMaxPerConversation: maxPer,
        })
      } catch (err) {
        if (err instanceof AiError) {
          return NextResponse.json(
            { error: err.message, code: err.code },
            { status: 400 },
          )
        }
        console.error('[ai/config POST] validation error:', err)
        return bad('Could not validate the API key with the provider.')
      }
    }

    const encryptedKey = rawKey ? encrypt(rawKey) : null
    // El modelo de respaldo pertenece al MISMO proveedor. Si se cambió de
    // proveedor, el fallback guardado ya no existe (p. ej. un modelo de
    // Groq en una config de Gemini): el turno principal termina bien y
    // después falla el respaldo con un 404. Se descarta al cambiar.
    const providerChanged = !!existing && existing.provider !== provider
    const baseShared = {
      provider,
      model,
      fallback_model: providerChanged ? null : fallbackModel,
      system_prompt: systemPrompt,
      is_active: isActive,
      auto_reply_enabled: autoReplyEnabled,
      auto_reply_max_per_conversation: maxPer,
    }
    const shared = {
      ...baseShared,
      business_hours_enabled: businessHoursEnabled,
      timezone,
      business_hours: businessHours,
    }

    const isMissingScheduleColumns = (err: { code?: string } | null) =>
      err?.code === '42703'

    if (existing) {
      const updatePayload = encryptedKey
        ? { ...shared, api_key: encryptedKey }
        : shared
      let { error: upErr } = await supabase
        .from('ai_configs')
        .update(updatePayload)
        .eq('account_id', accountId)
      // Base sin la migración 155: se guarda el resto y se ignora el
      // horario en vez de romper el guardado de la IA.
      if (isMissingScheduleColumns(upErr)) {
        const legacyPayload = encryptedKey
          ? { ...baseShared, api_key: encryptedKey }
          : baseShared
        ;({ error: upErr } = await supabase
          .from('ai_configs')
          .update(legacyPayload)
          .eq('account_id', accountId))
      }
      if (upErr) {
        console.error('[ai/config POST] update error:', upErr)
        return NextResponse.json(
          { error: 'Failed to save AI configuration' },
          { status: 500 },
        )
      }
    } else {
      let { error: insErr } = await supabase.from('ai_configs').insert({
        account_id: accountId,
        created_by: userId,
        api_key: encryptedKey, // guaranteed non-null: rawKey required when no existing row
        ...shared,
      })
      if (isMissingScheduleColumns(insErr)) {
        ;({ error: insErr } = await supabase.from('ai_configs').insert({
          account_id: accountId,
          created_by: userId,
          api_key: encryptedKey,
          ...baseShared,
        }))
      }
      if (insErr) {
        console.error('[ai/config POST] insert error:', insErr)
        return NextResponse.json(
          { error: 'Failed to save AI configuration' },
          { status: 500 },
        )
      }
    }

    return NextResponse.json({ success: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/**
 * DELETE /api/ai/config  (admin+)
 *
 * Removes the account's AI config (turns everything off and forgets the
 * key). Also used to recover from a corrupted encrypted key.
 */
export async function DELETE() {
  try {
    const { supabase, accountId } = await requireRole('admin')
    const { error } = await supabase
      .from('ai_configs')
      .delete()
      .eq('account_id', accountId)
    if (error) {
      console.error('[ai/config DELETE] error:', error)
      return NextResponse.json(
        { error: 'Failed to delete AI configuration' },
        { status: 500 },
      )
    }
    return NextResponse.json({ success: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
