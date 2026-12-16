import { NextResponse } from 'next/server'
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'

/**
 * GET /api/sms/history
 *
 * Últimos SMS salientes del negocio, leídos de `messages` (canal sms,
 * remitente agente). El historial de la página de SMS vivía solo en
 * memoria y se perdía al recargar; esto muestra lo que de verdad salió.
 */
export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount()

    const { data: messages, error } = await supabase
      .from('messages')
      .select('id, conversation_id, content_text, created_at, status')
      .eq('channel', 'sms')
      .eq('sender_type', 'agent')
      .order('created_at', { ascending: false })
      .limit(100)

    if (error) {
      console.error('[sms/history] messages:', error.message)
      return NextResponse.json(
        { error: 'No se pudo leer el historial de SMS.' },
        { status: 500 },
      )
    }

    const rows = (messages ?? []) as {
      id: string
      conversation_id: string
      content_text: string | null
      created_at: string
      status: string
    }[]

    const conversationIds = Array.from(
      new Set(rows.map((row) => row.conversation_id).filter(Boolean)),
    )

    const contactByConversation = new Map<
      string,
      { phone: string | null; name: string | null }
    >()

    if (conversationIds.length > 0) {
      const { data: conversations } = await supabase
        .from('conversations')
        .select('id, contact:contacts(phone, name)')
        .eq('account_id', accountId)
        .in('id', conversationIds)

      const rawConversations = (conversations ?? []) as unknown as {
        id: string
        contact:
          | { phone: string | null; name: string | null }
          | { phone: string | null; name: string | null }[]
          | null
      }[]

      for (const conv of rawConversations) {
        const contactRow = Array.isArray(conv.contact)
          ? conv.contact[0] ?? null
          : conv.contact
        contactByConversation.set(conv.id, {
          phone: contactRow?.phone ?? null,
          name: contactRow?.name ?? null,
        })
      }
    }

    const items = rows.map((row) => {
      const contact = contactByConversation.get(row.conversation_id)
      return {
        id: row.id,
        conversation_id: row.conversation_id,
        to: contact?.phone ?? '',
        name: contact?.name ?? null,
        message: row.content_text ?? '',
        sentAt: row.created_at,
        status: row.status,
      }
    })

    return NextResponse.json({ items })
  } catch (err) {
    return toErrorResponse(err)
  }
}
