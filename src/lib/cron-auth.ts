import { timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'

/**
 * Shared auth check for the automation/flow cron endpoints.
 *
 * Accepts the secret either as `x-cron-secret: <secret>` (external
 * pinger, documented in docs/recordatorios-cobranza.md style) or as
 * `Authorization: Bearer <secret>` (Vercel Cron convention). Both are
 * compared in constant time.
 *
 * Returns the response to short-circuit with (503/401) on failure, or
 * null when the caller is authorized.
 */
export function checkCronAuth(
  request: Request,
  expected: string | undefined = process.env.AUTOMATION_CRON_SECRET,
): NextResponse | null {
  if (!expected) {
    return NextResponse.json({ error: 'cron not configured' }, { status: 503 })
  }

  const candidates: string[] = []
  const header = request.headers.get('x-cron-secret')
  if (header) candidates.push(header)
  const auth = request.headers.get('authorization')
  if (auth) {
    const match = /^Bearer\s+(.+)$/i.exec(auth)
    if (match) candidates.push(match[1].trim())
  }

  const expectedBuf = Buffer.from(expected)
  for (const supplied of candidates) {
    const suppliedBuf = Buffer.from(supplied)
    if (
      suppliedBuf.length === expectedBuf.length &&
      timingSafeEqual(suppliedBuf, expectedBuf)
    ) {
      return null
    }
  }

  return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
}
