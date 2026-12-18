import type { SupabaseClient } from '@supabase/supabase-js'
import { decrypt } from '@/lib/whatsapp/encryption'

export type SmsProvider = 'textbee' | 'smsgate'

export interface TextbeeSmsConfig {
  provider: 'textbee'
  deviceId: string
  apiKey: string
}

export interface SmsgateSmsConfig {
  provider: 'smsgate'
  baseUrl: string
  username: string
  password: string
  deviceId: string
  webhookSecret: string
}

export type SmsConfig = TextbeeSmsConfig | SmsgateSmsConfig

/**
 * Row shape returned by `sms_config` after migration 153. Every new
 * column is optional here so the code keeps working against a database
 * where the migration has not been applied yet (`provider` defaults to
 * the legacy TextBee provider).
 */
export interface SmsConfigRow {
  account_id?: string | null
  created_by?: string | null
  device_id?: string | null
  api_key?: string | null
  provider?: string | null
  base_url?: string | null
  username?: string | null
  password?: string | null
  webhook_secret?: string | null
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

export function smsProviderOf(row: SmsConfigRow | null | undefined): SmsProvider {
  return row?.provider === 'smsgate' ? 'smsgate' : 'textbee'
}

/**
 * Pure presence check used by settings status / AI channel availability.
 * It never decrypts secrets; it only confirms the provider's required
 * columns are populated.
 */
export function isSmsConfigRowConfigured(
  row: SmsConfigRow | null | undefined,
): boolean {
  if (!row) return false
  if (smsProviderOf(row) === 'smsgate') {
    return Boolean(
      text(row.base_url) &&
        text(row.username) &&
        text(row.password) &&
        text(row.device_id) &&
        text(row.webhook_secret),
    )
  }
  return Boolean(text(row.device_id) && text(row.api_key))
}

/**
 * Parse and decrypt one `sms_config` row into the active provider config.
 * Returns `null` when required fields are missing or a secret can't be
 * decrypted (mismatched ENCRYPTION_KEY / corrupted row), so callers can
 * present a single "not configured" state without crashing.
 */
export function parseSmsConfigRow(
  row: SmsConfigRow | null | undefined,
): SmsConfig | null {
  if (!row) return null
  try {
    if (smsProviderOf(row) === 'smsgate') {
      const baseUrl = text(row.base_url).replace(/\/+$/, '')
      const username = text(row.username)
      const deviceId = text(row.device_id)
      const encryptedPassword = text(row.password)
      const encryptedSecret = text(row.webhook_secret)
      if (
        !baseUrl ||
        !username ||
        !deviceId ||
        !encryptedPassword ||
        !encryptedSecret
      ) {
        return null
      }
      return {
        provider: 'smsgate',
        baseUrl,
        username,
        deviceId,
        password: decrypt(encryptedPassword),
        webhookSecret: decrypt(encryptedSecret),
      }
    }

    const deviceId = text(row.device_id)
    const encryptedKey = text(row.api_key)
    if (!deviceId || !encryptedKey) return null
    return {
      provider: 'textbee',
      deviceId,
      apiKey: decrypt(encryptedKey),
    }
  } catch {
    return null
  }
}

/**
 * Load and decrypt the account's SMS config for *use* (send / received /
 * webhook). Works with any client: the RLS-scoped SSR client from a
 * dashboard route or the service-role admin client from a worker.
 *
 * Uses `select('*')` so the query is safe before migration 153 lands;
 * missing provider columns fall back to TextBee.
 */
export async function loadSmsConfig(
  db: SupabaseClient,
  accountId: string,
): Promise<SmsConfig | null> {
  const { data, error } = await db
    .from('sms_config')
    .select('*')
    .eq('account_id', accountId)
    .maybeSingle()

  if (error) throw error
  return parseSmsConfigRow((data ?? null) as SmsConfigRow | null)
}
