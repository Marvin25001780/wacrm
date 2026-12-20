import type { SupabaseClient } from '@supabase/supabase-js'
import type { ChatMessage } from './types'
import { aiContextMessageLimit } from './defaults'

interface DbMessage {
  sender_type: 'customer' | 'agent' | 'bot'
  content_text: string | null
}

export interface ConversationContextOptions {
  /**
   * Solo incluye mensajes creados DESPUES de esta marca (ISO).
   * Se usa tras reabrir una conversacion cerrada: la IA arranca un
   * ciclo limpio y no mezcla deudas o consultas viejas con la nueva.
   * El historial completo sigue visible para los asesores.
   */
  after?: string | null
}

/**
 * Fetch the last N text messages of a conversation and map them to the
 * provider-neutral chat shape. Customer messages become `user`; agent
 * and bot messages become `assistant`. Non-text messages (media,
 * templates, interactive) are excluded — they carry no text to model.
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
    .select('sender_type, content_text')
    .eq('conversation_id', conversationId)
    .neq('content_text', null)

  if (options.after) {
    query = query.gt('created_at', options.after)
  }

  const { data, error } = await query
    .order('created_at', { ascending: false })
    .limit(limit)

  if (error) throw error

  const rows = ((data ?? []) as DbMessage[]).reverse()
  return rows
    .filter((m) => m.content_text && m.content_text.trim())
    .map((m) => ({
      role: m.sender_type === 'customer' ? 'user' : 'assistant',
      content: m.content_text!.trim(),
    }))
}
