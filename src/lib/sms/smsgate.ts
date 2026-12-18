/**
 * SMS Gateway for Android (capcom6/android-sms-gateway) HTTP client.
 *
 * Works against the three deployment modes exposed by the project,
 * provided `baseUrl` is the API base where `/messages`, `/inbox` and
 * `/devices` live:
 *   - Cloud:   https://api.sms-gate.app/3rdparty/v1
 *   - Private: https://your-server.example/api/3rdparty/v1
 *   - Local:   http://<device-ip>:8080
 *
 * Authentication uses Basic Auth with the credentials configured in the
 * Android app. Errors from the gateway are surfaced verbatim so the
 * dashboard can show the real failure (device offline, no SIM, invalid
 * credentials, etc.) instead of pretending the SMS went out.
 */

import { normalizeSmsPhone } from './phone'

export const SMSGATE_CLOUD_BASE_URL = 'https://api.sms-gate.app/3rdparty/v1'
export const SMSGATE_DEFAULT_TIMEOUT_MS = 20000

export type SmsgateCredentials = {
  baseUrl: string
  username: string
  password: string
}

export type SmsgateSendConfig = SmsgateCredentials & {
  deviceId?: string | null
}

export type SmsgateResult<T = unknown> =
  | { ok: true; status: number; data: T }
  | { ok: false; status: number; error: string }

export function normalizeSmsgateBaseUrl(baseUrl: string): string {
  const trimmed = (baseUrl ?? '').trim()
  if (!trimmed) return ''
  return trimmed.replace(/\/+$/, '')
}

/**
 * Extract a readable error from the gateway response body. The API
 * returns JSON like `{ "message": "..." }` for application errors, and
 * plain text for proxies/gateways; fall back to the HTTP status code when
 * the body is empty.
 */
export function extractSmsgateError(status: number, bodyText: string): string {
  const text = (bodyText ?? '').trim()
  if (text) {
    try {
      const parsed = JSON.parse(text) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const obj = parsed as Record<string, unknown>
        for (const key of ['message', 'error', 'detail', 'title']) {
          const value = obj[key]
          if (typeof value === 'string' && value.trim()) return value.trim()
        }
      }
    } catch {
      // Not JSON — return the raw body below.
    }
    return text
  }
  return `HTTP ${status}`
}

function basicAuth(username: string, password: string): string {
  return `Basic ${Buffer.from(`${username}:${password}`, 'utf8').toString('base64')}`
}

function parseJson(text: string): unknown {
  if (!text) return null
  try {
    return JSON.parse(text) as unknown
  } catch {
    return null
  }
}

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error) {
    if (error.name === 'AbortError') return 'tiempo de espera agotado'
    return error.message || fallback
  }
  return fallback
}

async function smsgateRequest(
  creds: SmsgateCredentials,
  path: string,
  init: RequestInit,
  timeoutMs = SMSGATE_DEFAULT_TIMEOUT_MS,
): Promise<{ status: number; ok: boolean; text: string }> {
  const base = normalizeSmsgateBaseUrl(creds.baseUrl)
  if (!base) {
    throw new Error('Falta la URL base de la API de SMS Gateway for Android')
  }

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(`${base}${path}`, {
      ...init,
      signal: controller.signal,
      headers: {
        Authorization: basicAuth(creds.username, creds.password),
        Accept: 'application/json',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...(init.headers ?? {}),
      },
    })
    const text = await res.text().catch(() => '')
    return { status: res.status, ok: res.ok, text }
  } finally {
    clearTimeout(timeout)
  }
}

/** Send a single SMS through SMS Gateway for Android. */
export async function smsgateSendSms(
  config: SmsgateSendConfig,
  to: string,
  message: string,
): Promise<SmsgateResult> {
  try {
    const payload: Record<string, unknown> = {
      phoneNumbers: [normalizeSmsPhone(to)],
      textMessage: { text: message },
    }
    const deviceId = (config.deviceId ?? '').trim()
    if (deviceId) payload.deviceId = deviceId

    const res = await smsgateRequest(config, '/messages', {
      method: 'POST',
      body: JSON.stringify(payload),
    })
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        error: extractSmsgateError(res.status, res.text),
      }
    }
    return { ok: true, status: res.status, data: parseJson(res.text) }
  } catch (error) {
    return {
      ok: false,
      status: 0,
      error: errorMessage(
        error,
        'Error de red contactando SMS Gateway for Android',
      ),
    }
  }
}

/** Fetch recently received SMS from the device inbox. */
export async function smsgateFetchReceived(
  config: SmsgateSendConfig,
): Promise<SmsgateResult<unknown[]>> {
  try {
    const params = new URLSearchParams({ type: 'SMS', limit: '100' })
    const deviceId = (config.deviceId ?? '').trim()
    if (deviceId) params.set('deviceId', deviceId)

    const res = await smsgateRequest(
      config,
      `/inbox?${params.toString()}`,
      { method: 'GET' },
      15000,
    )
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        error: extractSmsgateError(res.status, res.text),
      }
    }

    const parsed = parseJson(res.text)
    let data: unknown[] = []
    if (Array.isArray(parsed)) {
      data = parsed
    } else if (parsed && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>
      if (Array.isArray(obj.data)) data = obj.data
      else if (Array.isArray(obj.messages)) data = obj.messages
      else if (Array.isArray(obj.items)) data = obj.items
    }
    return { ok: true, status: res.status, data }
  } catch (error) {
    return {
      ok: false,
      status: 0,
      error: errorMessage(
        error,
        'Error de red contactando SMS Gateway for Android',
      ),
    }
  }
}

/**
 * Best-effort credential check used when saving the config. Only an
 * explicit 401/403 blocks the save; network hiccups and other statuses
 * are accepted so a flaky gateway never prevents an admin from saving,
 * mirroring the TextBee verify behaviour.
 */
export async function verifySmsgateCredentials(
  config: SmsgateCredentials,
): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await smsgateRequest(
      config,
      '/devices',
      { method: 'GET' },
      15000,
    )
    if (res.ok) return { ok: true }
    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        error: `SMS Gateway for Android rechazó las credenciales: ${extractSmsgateError(res.status, res.text)}`,
      }
    }
    return { ok: true }
  } catch {
    return { ok: true }
  }
}
