import { describe, expect, it } from 'vitest'
import { checkCronAuth } from './cron-auth'

const SECRET = 's3cret-value-para-cron'

describe('checkCronAuth', () => {
  it('returns 503 when the secret is not configured', () => {
    const res = checkCronAuth(new Request('http://x/api'), undefined)
    expect(res?.status).toBe(503)
  })

  it('rejects requests with no credentials', () => {
    const res = checkCronAuth(new Request('http://x/api'), SECRET)
    expect(res?.status).toBe(401)
  })

  it('rejects a wrong secret', () => {
    const res = checkCronAuth(
      new Request('http://x/api', { headers: { 'x-cron-secret': 'nope' } }),
      SECRET,
    )
    expect(res?.status).toBe(401)
  })

  it('accepts the matching x-cron-secret header', () => {
    const res = checkCronAuth(
      new Request('http://x/api', { headers: { 'x-cron-secret': SECRET } }),
      SECRET,
    )
    expect(res).toBeNull()
  })

  it('accepts a matching Authorization: Bearer header', () => {
    const res = checkCronAuth(
      new Request('http://x/api', {
        headers: { authorization: `Bearer ${SECRET}` },
      }),
      SECRET,
    )
    expect(res).toBeNull()
  })

  it('rejects a Bearer token with the wrong value', () => {
    const res = checkCronAuth(
      new Request('http://x/api', {
        headers: { authorization: 'Bearer otra-cosa' },
      }),
      SECRET,
    )
    expect(res?.status).toBe(401)
  })
})
