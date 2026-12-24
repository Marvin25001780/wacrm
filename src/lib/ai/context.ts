import type { SupabaseClient } from '@supabase/supabase-js'
import type { ChatImage, ChatMessage } from './types'
import { aiContextMessageLimit } from './defaults'
import { loadMediaBytes, type ConversationMediaRow } from './transcribe'
import { detectImageMime } from '../collections/receipt-capture-shared'

interface DbMessage {
  id?: string | null
  sender_type: 'customer' | 'agent' | 'bot'
  content_text: string | null
  content_type?: string | null
  media_url?: string | null
  media_type?: string | null
  message_id?: string | null
  created_at?: string | null
}

export interface ConversationContextOptions {
  /**
   * Solo incluye mensajes creados DESPUES de esta marca (ISO).
   * Se usa tras reabrir una conversacion cerrada: la IA arranca un
   * ciclo limpio y no mezcla deudas o consultas viejas con la nueva.
   * El historial completo sigue visible para los asesores.
   */
  after?: string | null
  /**
   * Adjunta las imagenes recientes del cliente para que el modelo
   * multimodal las vea. Solo debe activarse cuando el proveedor IA
   * configurado soporta vision (Gemini, OpenAI, Anthropic o Groq).
   */
  includeImages?: boolean
}

/** Maximo de imagenes recientes que se envian al modelo por turno. */
const MAX_IMAGES_PER_TURN = 2
/** Tope por imagen para no armar peticiones gigantes (base64 crece ~33%). */
const MAX_IMAGE_BYTES = 4 * 1024 * 1024
/** Formatos que aceptan los proveedores con vision. */
const SUPPORTED_IMAGE_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
])

async function loadImageForContext(
  db: SupabaseClient,
  row: DbMessage,
  conversation: ConversationMediaRow,
): Promise<ChatImage | null> {
  try {
    const bytes = await loadMediaBytes(
      db,
      row.media_url ?? null,
      row.media_type ?? null,
      conversation,
      row.message_id ?? null,
      'image',
    )
    if (!bytes || bytes.buffer.length === 0) return null
    const declared = bytes.mimeType.split(';')[0].trim().toLowerCase()
    const mimeType = detectImageMime(bytes.buffer, declared).toLowerCase()
    if (!SUPPORTED_IMAGE_TYPES.has(mimeType)) return null
    if (bytes.buffer.length > MAX_IMAGE_BYTES) return null
    return { mimeType, dataBase64: bytes.buffer.toString('base64') }
  } catch (err) {
    console.warn(
      '[ai context] no se pudo cargar la imagen del mensaje:',
      err instanceof Error ? err.message : err,
    )
    return null
  }
}

/**
 * Fetch the last N messages of a conversation and map them to the
 * provider-neutral chat shape. Customer messages become `user`; agent
 * and bot messages become `assistant`. Non-text messages (media,
 * templates, interactive) are excluded unless `includeImages` is set
 * and they are customer images with readable bytes.
 *
 * Ordered oldest-first (chronological) so the transcript reads
 * naturally and the most recent customer message lands last.
 *
 * We include messages where content_text IS NOT NULL rather than
 * filtering by content_type = 'text' because media messages (image,
 * video, document) carry their caption in content_text and the AI
 * needs that context to reply coherently.  Interactive, location,
 * and sticker messages also populate content_text when meaningful.
 */
export async function buildConversationContext(
  db: SupabaseClient,
  conversationId: string,
  limit: number = aiContextMessageLimit(),
  options: ConversationContextOptions = {},
): Promise<ChatMessage[]> {
  let query = db
    .from('messages')
    .select(
      'id, sender_type, content_text, content_type, media_url, media_type, message_id, created_at',
    )
    .eq('conversation_id', conversationId)
    .neq('content_text', null)

  if (options.after) {
    query = query.gt('created_at', options.after)
  }

  const { data, error } = await query
    .order('created_at', { ascending: false })
    .limit(limit)

  if (error) throw error

  const textRows = ((data ?? []) as DbMessage[]).reverse()

  let imageRows: DbMessage[] = []
  let conversation: ConversationMediaRow | null = null

  if (options.includeImages) {
    const { data: convData, error: convError } = await db
      .from('conversations')
      .select('account_id, channel, whatsapp_config_id, external_contact_id')
      .eq('id', conversationId)
      .maybeSingle()

    if (!convError && convData) {
      conversation = convData as ConversationMediaRow
      let imageQuery = db
        .from('messages')
        .select(
          'id, sender_type, content_text, content_type, media_url, media_type, message_id, created_at',
        )
        .eq('conversation_id', conversationId)
        .eq('sender_type', 'customer')
        .eq('content_type', 'image')

      if (options.after) {
        imageQuery = imageQuery.gt('created_at', options.after)
      }

      const { data: imageData, error: imageError } = await imageQuery
        .order('created_at', { ascending: false })
        .limit(MAX_IMAGES_PER_TURN)

      if (!imageError) {
        imageRows = ((imageData ?? []) as DbMessage[]).reverse()
      }
    }
  }

  const rows: DbMessage[] = [...textRows]
  const byId = new Map<string, DbMessage>()
  for (const row of rows) {
    if (row.id) byId.set(row.id, row)
  }
  for (const img of imageRows) {
    const existing = img.id ? byId.get(img.id) : undefined
    if (existing) {
      // La imagen con pie ya vino en la consulta de texto: completar
      // los campos de media para poder adjuntarla al mismo turno.
      existing.content_type = existing.content_type ?? img.content_type
      existing.media_url = existing.media_url ?? img.media_url
      existing.media_type = existing.media_type ?? img.media_type
      existing.message_id = existing.message_id ?? img.message_id
    } else {
      rows.push(img)
      if (img.id) byId.set(img.id, img)
    }
  }
  if (imageRows.length > 0) {
    rows.sort((a, b) => (a.created_at ?? '').localeCompare(b.created_at ?? ''))
  }

  const out: ChatMessage[] = []
  for (const row of rows) {
    const text = row.content_text?.trim() ?? ''
    const isCustomerImage =
      row.sender_type === 'customer' && row.content_type === 'image'

    let image: ChatImage | null = null
    if (options.includeImages && isCustomerImage && conversation) {
      image = await loadImageForContext(db, row, conversation)
    }

    if (!text && !image) {
      if (isCustomerImage && options.includeImages) {
        // La imagen no se pudo descargar/leer: dejar constancia para que
        // el modelo no conteste al mensaje anterior como si nada.
        out.push({
          role: 'user',
          content:
            '[El cliente envió una imagen que no se pudo leer. Pídele que la reenvíe o que escriba los datos.]',
        })
      }
      continue
    }

    const message: ChatMessage = {
      role: row.sender_type === 'customer' ? 'user' : 'assistant',
      content: text,
    }
    if (image) message.images = [image]
    out.push(message)
  }

  return out
}
