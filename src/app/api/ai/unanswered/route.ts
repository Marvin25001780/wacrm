import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { rateLimitResponse, RATE_LIMITS } from "@/lib/rate-limit";
import { checkDistributedRateLimit } from "@/lib/rate-limit-distributed";

const STATUS_VALUES = ['pending', 'resolved', 'ignored'] as const

function parseStatus(value: unknown): (typeof STATUS_VALUES)[number] {
  return (STATUS_VALUES as readonly string[]).includes(String(value))
    ? (value as (typeof STATUS_VALUES)[number])
    : 'pending'
}

/**
 * GET /api/ai/unanswered  (admin+)
 *
 * Lista las preguntas que la IA no respondió (derivó a un asesor).
 * `?status=pending|resolved|ignored` (por defecto pending). Devuelve
 * también `pendingCount` para el contador de la tarjeta y
 * `migrationMissing` si la tabla de la migración 156 aún no existe
 * (así la pantalla no se rompe antes de aplicarla).
 */
export async function GET(request: Request) {
  try {
    const { supabase, accountId } = await requireRole('admin')

    const url = new URL(request.url)
    const status = parseStatus(url.searchParams.get('status'))

    const { data, error } = await supabase
      .from('ai_unanswered_questions')
      .select(
        'id, conversation_id, contact_id, channel, question, reason, agent_id, agent_name, status, created_at, resolved_at',
      )
      .eq('account_id', accountId)
      .eq('status', status)
      .order('created_at', { ascending: false })
      .limit(50)

    if (error) {
      if (error.code === '42P01') {
        return NextResponse.json({
          items: [],
          pendingCount: 0,
          migrationMissing: true,
        })
      }
      console.error('[ai/unanswered GET] fetch error:', error)
      return NextResponse.json(
        { error: 'No se pudieron cargar las preguntas sin respuesta.' },
        { status: 500 },
      )
    }

    const items = data ?? []
    // El contador siempre es el total real de pendientes (la lista trae
    // como maximo 50 filas, asi que no sirve como fuente del total).
    let pendingCount = status === 'pending' ? items.length : 0
    const { count, error: countErr } = await supabase
      .from('ai_unanswered_questions')
      .select('id', { count: 'exact', head: true })
      .eq('account_id', accountId)
      .eq('status', 'pending')
    if (!countErr) pendingCount = count ?? 0

    return NextResponse.json({ items, pendingCount })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/**
 * PATCH /api/ai/unanswered  (admin+)
 *
 * Marca una pregunta como `resolved` (ya respondida / pasada a
 * conocimiento) o `ignored`. También permite volverla a `pending`.
 * Body: { id: string, status: 'pending' | 'resolved' | 'ignored' }.
 */
export async function PATCH(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')

    const limit = await checkDistributedRateLimit(
      `ai-unanswered:${userId}`,
      RATE_LIMITS.adminAction,
    )
    if (!limit.success) return rateLimitResponse(limit)

    const body = await request.json().catch(() => null)
    const id = body && typeof body.id === 'string' ? body.id : null
    const rawStatus = body && typeof body.status === 'string' ? body.status : ''
    if (
      !id ||
      !(STATUS_VALUES as readonly string[]).includes(rawStatus)
    ) {
      return NextResponse.json(
        { error: 'Faltan la pregunta o un estado válido.' },
        { status: 400 },
      )
    }
    const status = rawStatus as (typeof STATUS_VALUES)[number]
    const now = new Date().toISOString()

    const { data, error } = await supabase
      .from('ai_unanswered_questions')
      .update({
        status,
        resolved_at: status === 'pending' ? null : now,
        resolved_by: status === 'pending' ? null : userId,
      })
      .eq('id', id)
      .eq('account_id', accountId)
      .select('id, status, resolved_at')
      .maybeSingle()

    if (error) {
      console.error('[ai/unanswered PATCH] update error:', error)
      return NextResponse.json(
        { error: 'No se pudo actualizar la pregunta.' },
        { status: 500 },
      )
    }
    if (!data) {
      return NextResponse.json(
        { error: 'Pregunta no encontrada.' },
        { status: 404 },
      )
    }

    return NextResponse.json({ ok: true, ...data })
  } catch (err) {
    return toErrorResponse(err)
  }
}
