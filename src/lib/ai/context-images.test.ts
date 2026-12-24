import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

const h = vi.hoisted(() => ({
  loadMediaBytes: vi.fn(),
}))

vi.mock('./transcribe', () => ({
  loadMediaBytes: h.loadMediaBytes,
}))

import { buildConversationContext } from './context'

interface Row {
  id: string
  sender_type: string
  content_text: string | null
  content_type: string
  media_url?: string | null
  media_type?: string | null
  message_id?: string | null
  created_at: string
}

function fakeDb(rows: Row[], imageRows: Row[]): SupabaseClient {
  const from = (table: string) => {
    const state: { filters: Record<string, unknown>; orderDesc: boolean } = {
      filters: {},
      orderDesc: false,
    }
    const terminal = () => {
      if (table === 'conversations') {
        return {
          data: {
            account_id: 'acct-1',
            channel: 'whatsapp',
            whatsapp_config_id: null,
            external_contact_id: '58412',
          },
          error: null,
        }
      }
      if (table !== 'messages') return { data: null, error: null }
      if (state.filters.sender_type === 'customer' && state.filters.content_type === 'image') {
        return { data: imageRows, error: null }
      }
      return { data: rows, error: null }
    }
    const query = {
      select: () => query,
      eq: (col: string, value: unknown) => {
        state.filters[col] = value
        return query
      },
      neq: () => query,
      gt: () => query,
      order: () => query,
      limit: () => query,
      maybeSingle: () => Promise.resolve(terminal()),
      then: (onFulfilled: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) =>
        Promise.resolve(terminal()).then(onFulfilled, onRejected),
    }
    return query
  }
  return { from } as unknown as SupabaseClient
}

const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])

beforeEach(() => {
  vi.clearAllMocks()
  h.loadMediaBytes.mockResolvedValue({
    buffer: jpeg,
    mimeType: 'image/jpeg',
    filename: 'comprobante.jpg',
  })
})

describe('buildConversationContext con imágenes', () => {
  it('adjunta la imagen reciente del cliente cuando includeImages está activo', async () => {
    const textRows: Row[] = [
      {
        id: 'm2',
        sender_type: 'customer',
        content_text: 'aquí está mi pago',
        content_type: 'text',
        created_at: '2026-12-20T10:01:00Z',
      },
      {
        id: 'm1',
        sender_type: 'agent',
        content_text: 'Hola',
        content_type: 'text',
        created_at: '2026-12-20T10:00:00Z',
      },
    ]
    const imageRows: Row[] = [
      {
        id: 'm3',
        sender_type: 'customer',
        content_text: null,
        content_type: 'image',
        media_url: '/api/whatsapp/media/123',
        media_type: 'image/jpeg',
        message_id: 'wamid-1',
        created_at: '2026-12-20T10:02:00Z',
      },
    ]

    const out = await buildConversationContext(fakeDb(textRows, imageRows), 'conv-1', 20, {
      includeImages: true,
    })

    expect(out).toHaveLength(3)
    expect(out[2]).toEqual({
      role: 'user',
      content: '',
      images: [{ mimeType: 'image/jpeg', dataBase64: jpeg.toString('base64') }],
    })
    expect(h.loadMediaBytes).toHaveBeenCalledWith(
      expect.anything(),
      '/api/whatsapp/media/123',
      'image/jpeg',
      expect.objectContaining({ account_id: 'acct-1' }),
      'wamid-1',
      'image',
    )
  })

  it('no adjunta imágenes cuando includeImages no está activo', async () => {
    const rows: Row[] = [
      {
        id: 'm2',
        sender_type: 'customer',
        content_text: 'texto',
        content_type: 'text',
        created_at: '2026-12-20T10:01:00Z',
      },
    ]
    const out = await buildConversationContext(fakeDb(rows, []), 'conv-1')
    expect(out).toEqual([{ role: 'user', content: 'texto' }])
    expect(h.loadMediaBytes).not.toHaveBeenCalled()
  })

  it('deja constancia si la imagen no se puede descargar', async () => {
    h.loadMediaBytes.mockResolvedValue(null)
    const imageRows: Row[] = [
      {
        id: 'm3',
        sender_type: 'customer',
        content_text: null,
        content_type: 'image',
        media_url: '/api/whatsapp/media/123',
        created_at: '2026-12-20T10:02:00Z',
      },
    ]

    const out = await buildConversationContext(fakeDb([], imageRows), 'conv-1', 20, {
      includeImages: true,
    })

    expect(out).toHaveLength(1)
    expect(out[0].role).toBe('user')
    expect(out[0].content).toContain('imagen')
    expect(out[0].images).toBeUndefined()
  })

  it('no duplica una imagen con pie que ya vino en la consulta de texto', async () => {
    const row: Row = {
      id: 'm3',
      sender_type: 'customer',
      content_text: 'ya pagué',
      content_type: 'image',
      media_url: '/api/whatsapp/media/123',
      created_at: '2026-12-20T10:02:00Z',
    }

    const out = await buildConversationContext(fakeDb([row], [row]), 'conv-1', 20, {
      includeImages: true,
    })

    expect(out).toHaveLength(1)
    expect(out[0].content).toBe('ya pagué')
    expect(out[0].images).toHaveLength(1)
  })
})
