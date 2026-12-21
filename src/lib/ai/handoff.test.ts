import { describe, it, expect, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { notifyAiHandoff, recordAiHandoffNote } from './handoff'

interface FakeState {
  existingHandoffs: { id: string }[]
  members: { user_id: string; role: string }[]
  contact: { name?: string | null; phone?: string | null } | null
  inserted: Record<string, unknown>[] | null
}

function fakeDb(state: FakeState): SupabaseClient {
  const db = {
    from(table: string) {
      if (table === 'notifications') {
        return {
          select: () => {
            const chain = {
              eq: () => chain,
              is: () => chain,
              limit: () => Promise.resolve({ data: state.existingHandoffs, error: null }),
            }
            return chain
          },
          insert: (rows: Record<string, unknown>[]) => {
            state.inserted = rows
            return Promise.resolve({ error: null })
          },
        }
      }
      if (table === 'account_members') {
        const chain = {
          select: () => chain,
          eq: () => chain,
          in: () => Promise.resolve({ data: state.members, error: null }),
        }
        return chain
      }
      if (table === 'contacts') {
        const chain = {
          select: () => chain,
          eq: () => chain,
          maybeSingle: () => Promise.resolve({ data: state.contact, error: null }),
        }
        return chain
      }
      throw new Error(`tabla inesperada: ${table}`)
    },
  }
  return db as unknown as SupabaseClient
}

const INPUT = {
  accountId: 'acct-1',
  conversationId: 'conv-1',
  contactId: 'contact-1',
  agentName: 'Sofia',
  channel: 'whatsapp',
  lastMessageText: 'Quiero hablar con una persona',
}

describe('notifyAiHandoff', () => {
  it('crea un aviso para owner, admin y agentes (sin viewers ni duplicados)', async () => {
    const state: FakeState = {
      existingHandoffs: [],
      members: [
        { user_id: 'u-owner', role: 'owner' },
        { user_id: 'u-admin', role: 'admin' },
        { user_id: 'u-agent', role: 'agent' },
        { user_id: 'u-agent', role: 'agent' },
        { user_id: 'u-viewer', role: 'viewer' },
      ],
      contact: { name: 'Maria Perez', phone: '+584141234567' },
      inserted: null,
    }

    const count = await notifyAiHandoff(fakeDb(state), INPUT)

    expect(count).toBe(3)
    expect(state.inserted?.map((r) => r.user_id)).toEqual(['u-owner', 'u-admin', 'u-agent'])
    expect(state.inserted?.[0]).toMatchObject({
      account_id: 'acct-1',
      conversation_id: 'conv-1',
      contact_id: 'contact-1',
      type: 'ai_handoff',
      actor_user_id: null,
      title: 'Sofia necesita ayuda',
    })
    expect(state.inserted?.[0].body).toContain('WhatsApp')
    expect(state.inserted?.[0].body).toContain('Maria Perez')
    expect(state.inserted?.[0].body).toContain('Quiero hablar con una persona')
  })

  it('no duplica si ya hay un aviso de handoff sin leer para el hilo', async () => {
    const state: FakeState = {
      existingHandoffs: [{ id: 'n-1' }],
      members: [{ user_id: 'u-owner', role: 'owner' }],
      contact: { name: 'Maria' },
      inserted: null,
    }

    const count = await notifyAiHandoff(fakeDb(state), INPUT)

    expect(count).toBe(0)
    expect(state.inserted).toBeNull()
  })

  it('usa titulo generico sin agente y el telefono si el contacto no tiene nombre', async () => {
    const state: FakeState = {
      existingHandoffs: [],
      members: [{ user_id: 'u-owner', role: 'owner' }],
      contact: { name: null, phone: '+584141234567' },
      inserted: null,
    }

    await notifyAiHandoff(fakeDb(state), {
      ...INPUT,
      agentName: null,
      channel: 'sms',
      lastMessageText: '',
    })

    const row = state.inserted?.[0]
    expect(row?.title).toBe('El asistente de IA necesita ayuda')
    expect(row?.body).toBe('SMS · +584141234567')
  })

  it('no inserta nada si no hay destinatarios', async () => {
    const state: FakeState = {
      existingHandoffs: [],
      members: [{ user_id: 'u-viewer', role: 'viewer' }],
      contact: { name: 'Maria' },
      inserted: null,
    }

    const count = await notifyAiHandoff(fakeDb(state), INPUT)

    expect(count).toBe(0)
    expect(state.inserted).toBeNull()
  })

  it('excluye a los usuarios indicados (p. ej. el asesor ya asignado)', async () => {
    const state: FakeState = {
      existingHandoffs: [],
      members: [
        { user_id: 'u-owner', role: 'owner' },
        { user_id: 'u-agent', role: 'agent' },
      ],
      contact: { name: 'Maria' },
      inserted: null,
    }

    const count = await notifyAiHandoff(fakeDb(state), {
      ...INPUT,
      excludeUserIds: ['u-agent'],
    })

    expect(count).toBe(1)
    expect(state.inserted?.map((r) => r.user_id)).toEqual(['u-owner'])
  })

  it('no lanza si todos los avisos fallan', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    // Fuerza un fallo de insert: la tabla notifications no tiene insert.
    const db = {
      from: (table: string) => {
        if (table === 'notifications') {
          const chain = {
            select: () => chain,
            eq: () => chain,
            is: () => chain,
            limit: () => Promise.resolve({ data: [], error: null }),
          }
          return chain
        }
        if (table === 'account_members') {
          const chain = {
            select: () => chain,
            eq: () => chain,
            in: () => Promise.resolve({ data: [{ user_id: 'u-owner', role: 'owner' }], error: null }),
          }
          return chain
        }
        const chain = {
          select: () => chain,
          eq: () => chain,
          maybeSingle: () => Promise.resolve({ data: { name: 'Maria' }, error: null }),
        }
        return chain
      },
    } as unknown as SupabaseClient

    await expect(notifyAiHandoff(db, INPUT)).resolves.toBe(0)
    errorSpy.mockRestore()
  })
})

describe('recordAiHandoffNote', () => {
  it('guarda un resumen con los ultimos mensajes reales del hilo', async () => {
    let inserted: Record<string, unknown> | null = null
    const db = {
      from: (table: string) => {
        if (table !== 'contact_notes') throw new Error(`tabla inesperada: ${table}`)
        return {
          insert: (row: Record<string, unknown>) => {
            inserted = row
            return Promise.resolve({ error: null })
          },
        }
      },
    } as unknown as SupabaseClient

    const ok = await recordAiHandoffNote(db, {
      accountId: 'acct-1',
      contactId: 'contact-1',
      userId: 'user-1',
      agentName: 'Sofia',
      channel: 'whatsapp',
      messages: [
        { role: 'user', content: 'Hola' },
        { role: 'assistant', content: 'Buenos dias, ¿en que le ayudo?' },
        { role: 'user', content: 'Quiero hablar con un asesor' },
      ],
    })

    expect(ok).toBe(true)
    expect(inserted).toMatchObject({
      account_id: 'acct-1',
      contact_id: 'contact-1',
      user_id: 'user-1',
    })
    const note = (inserted as { note_text?: string } | null)?.note_text ?? ''
    expect(note).toContain('Derivacion de Sofia a un asesor (WhatsApp)')
    expect(note).toContain('Cliente: Hola')
    expect(note).toContain('Sofia: Buenos dias')
    expect(note).toContain('Cliente: Quiero hablar con un asesor')
  })

  it('no escribe si falta el usuario o si la base falla', async () => {
    const db = {
      from: () => ({
        insert: () => Promise.resolve({ error: { message: 'boom' } }),
      }),
    } as unknown as SupabaseClient
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    await expect(
      recordAiHandoffNote(db, {
        accountId: 'acct-1',
        contactId: 'contact-1',
        userId: null,
        messages: [{ role: 'user', content: 'Hola' }],
      }),
    ).resolves.toBe(false)
    await expect(
      recordAiHandoffNote(db, {
        accountId: 'acct-1',
        contactId: 'contact-1',
        userId: 'user-1',
        messages: [{ role: 'user', content: 'Hola' }],
      }),
    ).resolves.toBe(false)

    errorSpy.mockRestore()
  })
})
