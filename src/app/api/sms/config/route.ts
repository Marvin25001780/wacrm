import { NextResponse } from 'next/server'
import {
  getCurrentAccount,
  requireRole,
  toErrorResponse,
} from '@/lib/auth/account'
import { rateLimitResponse, RATE_LIMITS } from "@/lib/rate-limit";
import { checkDistributedRateLimit } from "@/lib/rate-limit-distributed";
import { encrypt, decrypt } from '@/lib/whatsapp/encryption'
import {
  isSmsConfigRowConfigured,
  smsProviderOf,
  type SmsConfigRow,
  type SmsProvider,
} from '@/lib/sms/config'
import { normalizeSmsgateBaseUrl } from '@/lib/sms/smsgate'
import { verifySmsCredentials } from '@/lib/sms/provider'

function bad(message: string) {
  return NextResponse.json({ error: message }, { status: 400 })
}

function asTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function isMissingMigrationColumnError(
  error: { code?: string | null; message?: string | null } | null | undefined,
): boolean {
  if (!error) return false
  const code = error.code ?? ''
  const message = error.message ?? ''
  return (
    code === '42703' ||
    code === 'PGRST204' ||
    /(?:column .* does not exist|could not find the .* column)/i.test(message)
  )
}

function migrationPendingResponse() {
  return NextResponse.json(
    {
      error:
        'La base de datos aún no tiene las columnas de SMS Gateway for Android. Aplique la migración 153_sms_gateway.sql.',
    },
    { status: 500 },
  )
}

function saveErrorResponse(message: string) {
  console.error('[sms/config POST]', message)
  return NextResponse.json(
    { error: 'Failed to save SMS configuration' },
    { status: 500 },
  )
}

/**
 * GET /api/sms/config
 *
 * Any member may read the config so the SMS page can reflect whether
 * the account is set up. Secrets are NEVER returned — only boolean
 * `has_*` flags; the settings form shows a masked placeholder.
 */
export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount()

    const { data, error } = await supabase
      .from('sms_config')
      .select('*')
      .eq('account_id', accountId)
      .maybeSingle()

    if (error) {
      console.error('[sms/config GET] fetch error:', error)
      return NextResponse.json(
        { error: 'Failed to load SMS configuration' },
        { status: 500 },
      )
    }

    if (!data) {
      return NextResponse.json({
        configured: false,
        provider: null,
        device_id: null,
        base_url: null,
        username: null,
        has_key: false,
        has_password: false,
        has_webhook_secret: false,
      })
    }

    const row = data as SmsConfigRow
    return NextResponse.json({
      configured: isSmsConfigRowConfigured(row),
      provider: smsProviderOf(row),
      device_id: row.device_id ?? null,
      base_url: row.base_url ?? null,
      username: row.username ?? null,
      has_key: Boolean(row.api_key),
      has_password: Boolean(row.password),
      has_webhook_secret: Boolean(row.webhook_secret),
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/**
 * POST /api/sms/config  (admin+)
 *
 * Upsert the account's SMS provider config. Supports:
 *   - `provider: 'smsgate'` — SMS Gateway for Android: base_url, username,
 *     device_id, password, webhook_secret.
 *   - `provider: 'textbee'` — legacy TextBee: device_id, api_key.
 *
 * Every secret is encrypted with AES-256-GCM before storage and is never
 * echoed back. When a secret input is omitted the existing stored secret
 * is reused (the form only sends it when the user re-enters it).
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')

    const limit = await checkDistributedRateLimit(`sms-config:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object') return bad('Invalid request body')
    const payload = body as Record<string, unknown>

    const requestedProvider = asTrimmedString(payload.provider)
    if (
      requestedProvider &&
      requestedProvider !== 'textbee' &&
      requestedProvider !== 'smsgate'
    ) {
      return bad('Proveedor de SMS no válido.')
    }

    const { data: existingData, error: existingError } = await supabase
      .from('sms_config')
      .select('*')
      .eq('account_id', accountId)
      .maybeSingle()
    if (existingError) {
      console.error('[sms/config POST] existing fetch error:', existingError)
      return saveErrorResponse('existing fetch failed')
    }
    const existing = (existingData ?? null) as SmsConfigRow | null
    const existingProvider = existing ? smsProviderOf(existing) : null

    const provider: SmsProvider =
      (requestedProvider as SmsProvider | '') || existingProvider || 'textbee'

    const deviceId = asTrimmedString(payload.device_id)
    if (!deviceId) return bad('device_id es obligatorio.')

    if (provider === 'smsgate') {
      const rawBaseUrl =
        asTrimmedString(payload.base_url) ||
        (existingProvider === 'smsgate' ? asTrimmedString(existing?.base_url) : '')
      const baseUrl = normalizeSmsgateBaseUrl(rawBaseUrl)
      if (!baseUrl) return bad('La URL base de la API es obligatoria.')

      let parsedUrl: URL
      try {
        parsedUrl = new URL(baseUrl)
      } catch {
        return bad('La URL base de la API no es válida.')
      }
      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        return bad('La URL base de la API debe empezar con http:// o https://.')
      }

      const username =
        asTrimmedString(payload.username) ||
        (existingProvider === 'smsgate'
          ? asTrimmedString(existing?.username)
          : '')
      if (!username) return bad('El usuario de la API es obligatorio.')

      const rawPassword = asTrimmedString(payload.password)
      let passwordPlain: string
      let passwordStored: string
      if (rawPassword) {
        passwordPlain = rawPassword
        passwordStored = encrypt(rawPassword)
      } else if (existingProvider === 'smsgate' && existing?.password) {
        try {
          passwordPlain = decrypt(existing.password)
          passwordStored = existing.password
        } catch {
          return bad(
            'La contraseña guardada no se pudo descifrar; vuelva a ingresarla.',
          )
        }
      } else {
        return bad('La contraseña de la API es obligatoria.')
      }

      const rawWebhookSecret = asTrimmedString(payload.webhook_secret)
      let webhookSecretPlain: string
      let webhookSecretStored: string
      if (rawWebhookSecret) {
        webhookSecretPlain = rawWebhookSecret
        webhookSecretStored = encrypt(rawWebhookSecret)
      } else if (existingProvider === 'smsgate' && existing?.webhook_secret) {
        try {
          webhookSecretPlain = decrypt(existing.webhook_secret)
          webhookSecretStored = existing.webhook_secret
        } catch {
          return bad(
            'La signing key guardada no se pudo descifrar; vuelva a ingresarla.',
          )
        }
      } else {
        return bad('La signing key del webhook es obligatoria.')
      }

      // Verify with the gateway before persisting. A 401/403 blocks the
      // save; other outcomes are accepted best-effort.
      const check = await verifySmsCredentials({
        provider: 'smsgate',
        baseUrl,
        username,
        password: passwordPlain,
        deviceId,
        webhookSecret: webhookSecretPlain,
      })
      if (!check.ok) {
        return bad(
          check.error ?? 'No se pudieron validar las credenciales de SMS Gateway for Android.',
        )
      }

      return persistSmsConfig(supabase, accountId, userId, existing, {
        provider: 'smsgate',
        base_url: baseUrl,
        username,
        device_id: deviceId,
        password: passwordStored,
        webhook_secret: webhookSecretStored,
        api_key: null,
      })
    }

    // TextBee (legacy)
    const rawKey = asTrimmedString(payload.api_key)
    let apiKeyPlain: string
    let encryptedKey: string
    if (rawKey) {
      apiKeyPlain = rawKey
      encryptedKey = encrypt(rawKey)
    } else if (existing?.api_key) {
      try {
        apiKeyPlain = decrypt(existing.api_key)
        encryptedKey = existing.api_key
      } catch {
        return bad(
          'Stored API key could not be decrypted — re-enter your key.',
        )
      }
    } else {
      return bad('api_key is required')
    }

    const check = await verifySmsCredentials({
      provider: 'textbee',
      deviceId,
      apiKey: apiKeyPlain,
    })
    if (!check.ok) {
      return bad(check.error ?? 'Could not validate the textbee credentials.')
    }

    return persistSmsConfig(supabase, accountId, userId, existing, {
      provider: 'textbee',
      device_id: deviceId,
      api_key: encryptedKey,
      base_url: null,
      username: null,
      password: null,
      webhook_secret: null,
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

async function persistSmsConfig(
  supabase: Awaited<ReturnType<typeof requireRole>>['supabase'],
  accountId: string,
  userId: string,
  existing: SmsConfigRow | null,
  payload: {
    provider: SmsProvider
    device_id: string
    api_key: string | null
    base_url: string | null
    username: string | null
    password: string | null
    webhook_secret: string | null
  },
) {
  if (existing) {
    const { error } = await supabase
      .from('sms_config')
      .update(payload)
      .eq('account_id', accountId)
    if (!error) {
      return NextResponse.json({ success: true, provider: payload.provider })
    }
    if (isMissingMigrationColumnError(error)) {
      if (payload.provider === 'smsgate') return migrationPendingResponse()
      // Deploy-before-migration safety net: legacy TextBee save still works.
      const legacyUpdate: Record<string, unknown> = {
        device_id: payload.device_id,
      }
      if (payload.api_key) legacyUpdate.api_key = payload.api_key
      const { error: retryError } = await supabase
        .from('sms_config')
        .update(legacyUpdate)
        .eq('account_id', accountId)
      if (!retryError) {
        return NextResponse.json({ success: true, provider: 'textbee' })
      }
      console.error('[sms/config POST] legacy update error:', retryError)
      return NextResponse.json(
        { error: 'Failed to save SMS configuration' },
        { status: 500 },
      )
    }
    console.error('[sms/config POST] update error:', error)
    return NextResponse.json(
      { error: 'Failed to save SMS configuration' },
      { status: 500 },
    )
  }

  const insertPayload = {
    account_id: accountId,
    created_by: userId,
    ...payload,
  }
  const { error } = await supabase.from('sms_config').insert(insertPayload)
  if (!error) {
    return NextResponse.json({ success: true, provider: payload.provider })
  }
  if (isMissingMigrationColumnError(error)) {
    if (payload.provider === 'smsgate') return migrationPendingResponse()
    if (!payload.api_key) {
      return NextResponse.json(
        { error: 'Failed to save SMS configuration' },
        { status: 500 },
      )
    }
    const { error: retryError } = await supabase.from('sms_config').insert({
      account_id: accountId,
      created_by: userId,
      device_id: payload.device_id,
      api_key: payload.api_key,
    })
    if (!retryError) {
      return NextResponse.json({ success: true, provider: 'textbee' })
    }
    console.error('[sms/config POST] legacy insert error:', retryError)
    return NextResponse.json(
      { error: 'Failed to save SMS configuration' },
      { status: 500 },
    )
  }
  console.error('[sms/config POST] insert error:', error)
  return NextResponse.json(
    { error: 'Failed to save SMS configuration' },
    { status: 500 },
  )
}

/**
 * DELETE /api/sms/config  (admin+)
 *
 * Removes the account's SMS provider config. Also used to recover from a
 * corrupted encrypted secret.
 */
export async function DELETE() {
  try {
    const { supabase, accountId } = await requireRole('admin')
    const { error } = await supabase
      .from('sms_config')
      .delete()
      .eq('account_id', accountId)
    if (error) {
      console.error('[sms/config DELETE] error:', error)
      return NextResponse.json(
        { error: 'Failed to delete SMS configuration' },
        { status: 500 },
      )
    }
    return NextResponse.json({ success: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
