import { describe, it, expect, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { reopenClosedConversation } from './reopen'

function fakeDb(opts: { error?: unknown } = {}) {
  const state = {
    payload: null as Record<string, unknown> | null,
    filters: [] as [string, unknown][],
  }
  const chain = {
    from: () => chain,
    update: (payload: Record<string, unknown>) => {
      state.payload = payload
      return chain
    },
    eq: (column: string, value: unknown) => {
      state.filters.push([column, value])
      return chain
    },
    then: (resolve: (value: unknown) => unknown) =>
      Promise.resolve({ error: opts.error ?? null }).then(resolve),
  }
  return { db: chain as unknown as SupabaseClient, state }
}

describe('reopenClosedConversation', () => {
  it('no hace nada si la conversacion no esta cerrada', async () => {
    const update = vi.fn()
    const db = { from: () => ({ update }) } as unknown as SupabaseClient
    expect(
      await reopenClosedConversation(db, { id: 'conv-1', status: 'open' }),
    ).toBe(false)
    expect(update).not.toHaveBeenCalled()
  })

  it('reabre, limpia asignacion y reinicia el estado de la IA', async () => {
    const { db, state } = fakeDb()
    expect(
      await reopenClosedConversation(db, { id: 'conv-1', status: 'closed' }),
    ).toBe(true)

    expect(state.payload).toMatchObject({
      status: 'open',
      assigned_agent_id: null,
      ai_reply_count: 0,
      ai_autoreply_disabled: false,
      ai_processing_at: null,
    })
    expect(state.filters).toEqual([
      ['id', 'conv-1'],
      ['status', 'closed'],
    ])
  })

  it('devuelve false y no lanza si la actualizacion falla', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { db } = fakeDb({ error: { message: 'boom' } })
    expect(
      await reopenClosedConversation(db, { id: 'conv-1', status: 'closed' }),
    ).toBe(false)
    errorSpy.mockRestore()
  })
})
