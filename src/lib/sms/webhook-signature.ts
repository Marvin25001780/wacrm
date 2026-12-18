import { createHmac, timingSafeEqual } from 'node:crypto'

/**
 * Verify the HMAC-SHA256 signature attached to SMS Gateway for Android
 * webhook deliveries.
 *
 * The Android app sends:
 *   X-Signature: hex HMAC-SHA256(secret, rawBody + timestamp)
 *   X-Timestamp: unix timestamp in seconds (string)
 *
 * `secret` is the "Signing Key" configured in the app under
 * Settings → Webhooks. We reject deliveries older/newer than 5 minutes
 * to prevent replay, compare signatures in constant time, and fail closed
 * when any header or the secret is missing.
 */
export const SMSGATE_SIGNATURE_TOLERANCE_SECONDS = 300

export function verifySmsgateSignature(
  rawBody: string,
  signatureHeader: string | null,
  timestampHeader: string | null,
  secret: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): boolean {
  if (!secret) return false

  const signature = (signatureHeader ?? '').trim().toLowerCase()
  const timestampText = (timestampHeader ?? '').trim()
  if (!signature || !timestampText) return false

  const timestamp = Number(timestampText)
  if (!Number.isFinite(timestamp)) return false
  if (Math.abs(nowSeconds - timestamp) > SMSGATE_SIGNATURE_TOLERANCE_SECONDS) {
    return false
  }

  // The app signs `content.text + timestamp` with the timestamp string it
  // puts in the X-Timestamp header (unix seconds).
  const expected = createHmac('sha256', secret)
    .update(`${rawBody}${timestampText}`)
    .digest('hex')

  const normalizedGiven = signature.startsWith('sha256=')
    ? signature.slice('sha256='.length)
    : signature

  const a = Buffer.from(expected, 'utf8')
  const b = Buffer.from(normalizedGiven, 'utf8')
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}
