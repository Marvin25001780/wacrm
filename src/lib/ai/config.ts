import type { SupabaseClient } from '@supabase/supabase-js'
import { decrypt } from '@/lib/whatsapp/encryption'
import type { AiConfig, AiProvider } from './types'
import {
  normalizeBusinessHours,
  normalizeTimezone,
  type BusinessHours,
} from './business-hours'

interface AiConfigRow {
  provider: AiProvider
  model: string
  fallback_model: string | null
  api_key: string
  system_prompt: string | null
  is_active: boolean
  auto_reply_enabled: boolean
  auto_reply_max_per_conversation: number
  business_hours_enabled?: boolean | null
  timezone?: string | null
  business_hours?: unknown
}

interface AiConfigRowLegacy {
  provider: AiProvider
  model: string
  fallback_model: string | null
  api_key: string
  system_prompt: string | null
  is_active: boolean
  auto_reply_enabled: boolean
  auto_reply_max_per_conversation: number
}

const CONFIG_COLUMNS =
  'provider, model, fallback_model, api_key, system_prompt, is_active, auto_reply_enabled, auto_reply_max_per_conversation'

// Migración 155: columnas opcionales de horario de atención.
const CONFIG_COLUMNS_WITH_SCHEDULE = `${CONFIG_COLUMNS}, business_hours_enabled, timezone, business_hours`

/**
 * Load and decrypt the account's AI config for *use* (draft or
 * auto-reply). Returns `null` when there's no row or the master switch
 * (`is_active`) is off — both mean "AI is not available", which callers
 * treat identically. Throws only if the stored key can't be decrypted
 * (mismatched `ENCRYPTION_KEY`), so that distinct failure surfaces
 * rather than looking like "not configured".
 *
 * Works with any client: pass the RLS-scoped SSR client from a
 * dashboard route, or the service-role admin client from the webhook.
 *
 * Si la base todavía no tiene la migración 155 (columnas del horario),
 * el SELECT falla con 42703 y se reintenta con las columnas clásicas:
 * la IA sigue funcionando sin horario en vez de apagarse en silencio.
 */
export async function loadAiConfig(
  db: SupabaseClient,
  accountId: string,
): Promise<AiConfig | null> {
  let data: unknown = null
  let error: { code?: string; message?: string } | null = null

  const primary = await db
    .from('ai_configs')
    .select(CONFIG_COLUMNS_WITH_SCHEDULE)
    .eq('account_id', accountId)
    .maybeSingle()

  data = primary.data
  error = primary.error

  if (error?.code === '42703') {
    const legacy = await db
      .from('ai_configs')
      .select(CONFIG_COLUMNS)
      .eq('account_id', accountId)
      .maybeSingle()
    data = legacy.data
    error = legacy.error
  }

  if (error) throw error
  if (!data) return null

  const row = data as AiConfigRow | AiConfigRowLegacy
  if (!row.is_active) return null
  // Defensive: the column is NOT NULL, but a partial write / manual DB
  // edit could leave it empty. Treat a missing key as "not configured"
  // rather than letting decrypt() throw on null.
  if (!row.api_key) return null

  const scheduleRow = row as AiConfigRow

  return {
    provider: row.provider,
    model: row.model,
    apiKey: decrypt(row.api_key),
    systemPrompt: row.system_prompt,
    isActive: row.is_active,
    autoReplyEnabled: row.auto_reply_enabled,
    autoReplyMaxPerConversation: row.auto_reply_max_per_conversation,
    fallbackModel: row.fallback_model,
    businessHoursEnabled: scheduleRow.business_hours_enabled === true,
    timezone: normalizeTimezone(scheduleRow.timezone),
    businessHours: normalizeBusinessHours(
      scheduleRow.business_hours,
    ) as BusinessHours,
  }
}
