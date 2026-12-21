import { describe, it, expect, vi, afterEach } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  MAX_QUESTION_LENGTH,
  cleanQuestion,
  recordUnansweredQuestion,
} from './unanswered'

interface FakeDbOptions {
  existing?: Array<{ id: string }> | null
  lookupError?: { code?: string; message: string } | null
  insertError?: { code?: string; message: string } | null
  throwOnInsert?: boolean
}

function fakeDb(options: FakeDbOptions = {}) {
  const state = {
    lookups: [] as Array<{ column: string; value: unknown }>,
    inserted: null as Record<string, unknown> | null,
    inserts: 0,
  }

  const db = {
    from(table: string) {
      expect(table).toBe('ai_unanswered_questions')
      return {
        select(columns: string) {
          expect(columns).toBe('id')
          const lookup = {
            eq(column: string, value: unknown) {
              state.lookups.push({ column, value })
              return lookup
            },
            limit(count: number) {
              expect(count).toBe(1)
              return Promise.resolve({
                data: options.existing ?? null,
                error: options.lookupError ?? null,
              })
            },
          }
          return lookup
        },
        insert(payload: Record<string, unknown>) {
          state.inserts += 1
          state.inserted = payload
          if (options.throwOnInsert) {
            return Promise.reject(new Error('conexion caida'))
          }
          return Promise.resolve({ error: options.insertError ?? null })
        },
      }
    },
  }

  return { db: db as unknown as SupabaseClient, state }
}

const INPUT = {
  accountId: 'acct-1',
  conversationId: 'conv-1',
  contactId: 'contact-1',
  question: '  ¿Tienen Cashea?  ',
  channel: 'whatsapp',
  agentId: 'agent-sofia',
  agentName: 'Sofia',
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('cleanQuestion', () => {
  it('recorta espacios y conserva el texto', () => {
    expect(cleanQuestion('  Hola  ')).toBe('Hola')
    expect(cleanQuestion(INPUT.question)).toBe('¿Tienen Cashea?')
  })

  it('devuelve vacio para valores que no son texto o estan en blanco', () => {
    expect(cleanQuestion(null)).toBe('')
    expect(cleanQuestion(undefined)).toBe('')
    expect(cleanQuestion(123)).toBe('')
    expect(cleanQuestion('   ')).toBe('')
  })

  it('limita preguntas largas con elipsis', () => {
    const long = 'a'.repeat(MAX_QUESTION_LENGTH + 50)
    const cleaned = cleanQuestion(long)
    expect(cleaned).toHaveLength(MAX_QUESTION_LENGTH)
    expect(cleaned.endsWith('…')).toBe(true)
  })

  it('no toca una pregunta justo del largo maximo', () => {
    const exact = 'b'.repeat(MAX_QUESTION_LENGTH)
    expect(cleanQuestion(exact)).toBe(exact)
  })
})

describe('recordUnansweredQuestion', () => {
  it('registra la pregunta con el contexto del handoff', async () => {
    const { db, state } = fakeDb({ existing: [] })

    const ok = await recordUnansweredQuestion(db, INPUT)

    expect(ok).toBe(true)
    expect(state.inserts).toBe(1)
    expect(state.inserted).toEqual({
      account_id: 'acct-1',
      conversation_id: 'conv-1',
      contact_id: 'contact-1',
      agent_id: 'agent-sofia',
      agent_name: 'Sofia',
      channel: 'whatsapp',
      question: '¿Tienen Cashea?',
      reason: 'handoff',
    })
    expect(state.lookups).toEqual([
      { column: 'account_id', value: 'acct-1' },
      { column: 'conversation_id', value: 'conv-1' },
      { column: 'question', value: '¿Tienen Cashea?' },
      { column: 'status', value: 'pending' },
    ])
  })

  it('no inserta si la pregunta esta vacia', async () => {
    const { db, state } = fakeDb()

    const ok = await recordUnansweredQuestion(db, { ...INPUT, question: '   ' })

    expect(ok).toBe(false)
    expect(state.inserts).toBe(0)
    expect(state.lookups).toHaveLength(0)
  })

  it('no duplica si ya hay una pendiente igual en el mismo hilo', async () => {
    const { db, state } = fakeDb({ existing: [{ id: 'row-1' }] })

    const ok = await recordUnansweredQuestion(db, INPUT)

    expect(ok).toBe(false)
    expect(state.inserts).toBe(0)
  })

  it('completa campos opcionales como null', async () => {
    const { db, state } = fakeDb({ existing: [] })

    const ok = await recordUnansweredQuestion(db, {
      accountId: 'acct-1',
      conversationId: 'conv-1',
      contactId: 'contact-1',
      question: 'Hola',
    })

    expect(ok).toBe(true)
    expect(state.inserted).toMatchObject({
      agent_id: null,
      agent_name: null,
      channel: null,
      reason: 'handoff',
    })
  })

  it('no inserta ni falla si falta la tabla (42P01 en la busqueda)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { db, state } = fakeDb({
      lookupError: { code: '42P01', message: 'relation does not exist' },
    })

    const ok = await recordUnansweredQuestion(db, INPUT)

    expect(ok).toBe(false)
    expect(state.inserts).toBe(0)
  })

  it('no inserta si falta alguna columna (42703 en la busqueda)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { db, state } = fakeDb({
      lookupError: { code: '42703', message: 'column does not exist' },
    })

    const ok = await recordUnansweredQuestion(db, INPUT)

    expect(ok).toBe(false)
    expect(state.inserts).toBe(0)
  })

  it('si la busqueda falla por otra causa avisa e intenta insertar igual', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { db, state } = fakeDb({
      lookupError: { code: '500', message: 'timeout' },
    })

    const ok = await recordUnansweredQuestion(db, INPUT)

    expect(ok).toBe(true)
    expect(state.inserts).toBe(1)
    expect(warn).toHaveBeenCalled()
  })

  it('devuelve false y registra el error si el insert falla', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { db } = fakeDb({
      existing: [],
      insertError: { code: '23505', message: 'duplicate key' },
    })

    const ok = await recordUnansweredQuestion(db, INPUT)

    expect(ok).toBe(false)
    expect(error).toHaveBeenCalled()
  })

  it('devuelve false sin lanzar si el insert arroja excepcion', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { db } = fakeDb({ existing: [], throwOnInsert: true })

    await expect(recordUnansweredQuestion(db, INPUT)).resolves.toBe(false)
    expect(error).toHaveBeenCalled()
  })

  it('no falla el handoff si faltan columnas al insertar', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { db } = fakeDb({
      existing: [],
      insertError: { code: '42703', message: 'column does not exist' },
    })

    await expect(recordUnansweredQuestion(db, INPUT)).resolves.toBe(false)
  })
})
