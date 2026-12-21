import type { SupabaseClient } from '@supabase/supabase-js'

// ============================================================
// Registro de preguntas sin respuesta (migración 156).
//
// Cuando la IA (Sofía o el prompt global) decide derivar a un asesor
// en vez de contestar, guardamos el último mensaje del cliente en
// `ai_unanswered_questions` para que el equipo lo revise en Ajustes y
// lo convierta en Q&A o artículo de conocimiento.
//
// Es best-effort: si la tabla aún no existe (42P01) o la inserción
// falla, el handoff sigue su curso sin lanzar. Deduplica mientras haya
// una pendiente con la misma pregunta en el mismo hilo.
// ============================================================

export type UnansweredStatus = 'pending' | 'resolved' | 'ignored'

export type UnansweredReason = 'handoff'

export interface UnansweredQuestionInput {
  accountId: string
  conversationId: string
  contactId: string
  /** Último mensaje del cliente (texto). Vacío = no se registra. */
  question: string | null | undefined
  channel?: string | null
  agentId?: string | null
  agentName?: string | null
  reason?: UnansweredReason
}

export const MAX_QUESTION_LENGTH = 2000

/** Normaliza el texto a guardar: recorta extremos y limita el largo. */
export function cleanQuestion(value: unknown): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  if (trimmed.length <= MAX_QUESTION_LENGTH) return trimmed
  return `${trimmed.slice(0, MAX_QUESTION_LENGTH - 1).trimEnd()}…`
}

/**
 * Registra una pregunta sin respuesta. Devuelve true si insertó una
 * fila nueva y false si la saltó (vacía, duplicada pendiente, tabla
 * ausente o error). Nunca lanza.
 */
export async function recordUnansweredQuestion(
  db: SupabaseClient,
  input: UnansweredQuestionInput,
): Promise<boolean> {
  try {
    const question = cleanQuestion(input.question)
    if (!question) return false

    const { data: existing, error: lookupErr } = await db
      .from('ai_unanswered_questions')
      .select('id')
      .eq('account_id', input.accountId)
      .eq('conversation_id', input.conversationId)
      .eq('question', question)
      .eq('status', 'pending')
      .limit(1)

    if (lookupErr) {
      if (lookupErr.code === '42P01' || lookupErr.code === '42703') return false
      console.warn(
        '[ai unanswered] no se pudo comprobar duplicados:',
        lookupErr.message,
      )
    } else if (Array.isArray(existing) && existing.length > 0) {
      return false
    }

    const { error } = await db.from('ai_unanswered_questions').insert({
      account_id: input.accountId,
      conversation_id: input.conversationId,
      contact_id: input.contactId,
      agent_id: input.agentId ?? null,
      agent_name: input.agentName ?? null,
      channel: input.channel ?? null,
      question,
      reason: input.reason ?? 'handoff',
    })

    if (error) {
      if (error.code === '42P01') return false
      console.error(
        '[ai unanswered] no se pudo registrar la pregunta:',
        error.message,
      )
      return false
    }
    return true
  } catch (err) {
    console.error(
      '[ai unanswered] error inesperado:',
      err instanceof Error ? err.message : err,
    )
    return false
  }
}
