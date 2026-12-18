import type { SmsConfig } from './config'
import { smsgateFetchReceived, smsgateSendSms, verifySmsgateCredentials } from './smsgate'
import { textbeeFetchReceived, textbeeSendSms, verifyTextbeeCredentials } from './textbee'

export type SmsGatewayResult<T = unknown> =
  | { ok: true; status: number; data: T }
  | { ok: false; status: number; error: string }

/** Dispatch an outgoing SMS to whichever provider the account uses. */
export async function sendSms(
  config: SmsConfig,
  to: string,
  message: string,
): Promise<SmsGatewayResult> {
  if (config.provider === 'smsgate') {
    return smsgateSendSms(config, to, message)
  }
  return textbeeSendSms(config.deviceId, config.apiKey, to, message)
}

/** Dispatch the inbox poll to whichever provider the account uses. */
export async function fetchReceivedSms(
  config: SmsConfig,
): Promise<SmsGatewayResult<unknown[]>> {
  if (config.provider === 'smsgate') {
    return smsgateFetchReceived(config)
  }
  return textbeeFetchReceived(config.deviceId, config.apiKey)
}

/**
 * Best-effort credential check used before saving the config. Only an
 * explicit 401/403 blocks the save; flaky gateways/network errors are
 * accepted, same as the original TextBee flow.
 */
export async function verifySmsCredentials(
  config: SmsConfig,
): Promise<{ ok: boolean; error?: string }> {
  if (config.provider === 'smsgate') {
    return verifySmsgateCredentials(config)
  }
  return verifyTextbeeCredentials(config.deviceId, config.apiKey)
}
