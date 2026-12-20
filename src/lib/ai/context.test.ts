import { describe, it, expect } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { buildConversationContext } from './context'

/** Minimal fake matching the query chain in buildConversationContext:
 *  from().select().eq().neq()[.gt()].order().limit() → { data, error }. */
function fakeDb(rows: unknown[], calls?: string[]): SupabaseClient {
  const chain = {
    from: () => chain,
    select: () => chain,
    eq: () => chain,
    neq: () => chain,
    gt: (column: string, value: unknown) => {
      calls?.push(`gt:${column}:${String(value)}`)
      return chain
    },
    order: () => chain,
    limit: () => Promise.resolve({ data: rows, error: null }),
  }
  return chain as unknown as SupabaseClient
}

describe('buildConversationContext', () => {
  it('maps sender_type to role and returns chronological order', async () => {
    // DB returns newest-first (created_at DESC); the fn reverses it.
    const rows = [
      { sender_type: 'customer', content_text: 'third' },
      { sender_type: 'agent', content_text: 'second' },
      { sender_type: 'customer', content_text: 'first' },
    ]
    const out = await buildConversationContext(fakeDb(rows), 'conv-1')
    expect(out).toEqual([
      { role: 'user', content: 'first' },
      { role: 'assistant', content: 'second' },
      { role: 'user', content: 'third' },
    ])
  })

  it('treats bot messages as assistant', async () => {
    const out = await buildConversationContext(
      fakeDb([{ sender_type: 'bot', content_text: 'auto reply' }]),
      'conv-1',
    )
    expect(out).toEqual([{ role: 'assistant', content: 'auto reply' }])
  })

  it('drops empty / whitespace-only messages', async () => {
    const out = await buildConversationContext(
      fakeDb([
        { sender_type: 'customer', content_text: '   ' },
        { sender_type: 'customer', content_text: null },
        { sender_type: 'customer', content_text: 'real' },
      ]),
      'conv-1',
    )
    expect(out).toEqual([{ role: 'user', content: 'real' }])
  })

  it('filters messages after the last closure when a boundary is given', async () => {
    const calls: string[] = []
    const boundary = '2026-12-01T10:00:00.000Z'
    await buildConversationContext(
      fakeDb([{ sender_type: 'customer', content_text: 'nuevo' }], calls),
      'conv-1',
      undefined,
      { after: boundary },
    )
    expect(calls).toEqual([`gt:created_at:${boundary}`])
  })

  it('does not filter when there is no boundary', async () => {
    const calls: string[] = []
    await buildConversationContext(
      fakeDb([{ sender_type: 'customer', content_text: 'hola' }], calls),
      'conv-1',
      undefined,
      { after: null },
    )
    expect(calls).toEqual([])
  })
})
