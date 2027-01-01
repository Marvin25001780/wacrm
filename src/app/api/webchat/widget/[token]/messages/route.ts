import { NextResponse, after } from 'next/server';
import { webchatAdmin } from '@/lib/webchat/admin-client';
import { rateLimitResponse } from '@/lib/rate-limit';
import { checkDistributedRateLimit } from '@/lib/rate-limit-distributed';
import {
  findWebchatConversationBySession,
  ingestWebchatInbound,
  isWebchatSessionToken,
  resolveWebchatAuthorId,
} from '@/lib/webchat/conversation';

// ============================================================
// GET/POST /api/webchat/widget/[token]/messages  —  chat público
//
// GET  — el widget hace polling de los mensajes de SU sesión
//        (cabecera `x-webchat-session` o `?session=`).
// POST — el visitante envía un mensaje de texto o toca un botón/
//        fila de un mensaje interactivo de un flujo.
//
// Público sin sesión: service-role, rate-limit y sesión anónima
// aleatoria que identifica únicamente su propia conversación.
// ============================================================

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TEXT_MAX = 2000;
const REPLY_MAX = 200;

function clientIp(request: Request): string {
  const xff = request.headers.get('x-forwarded-for');
  if (xff) return xff.split(',')[0].trim();
  return request.headers.get('x-real-ip') ?? 'unknown';
}

interface PublicMessageRow {
  id: string;
  sender_type: string;
  content_type: string;
  content_text: string | null;
  media_url: string | null;
  interactive_payload: unknown;
  created_at: string;
}

async function loadEnabledConfig(token: string) {
  const admin = webchatAdmin();
  const { data: cfg, error } = await admin
    .from('webchat_configs')
    .select('account_id, created_by, enabled')
    .eq('token', token)
    .maybeSingle();
  if (error) {
    console.error('[webchat/messages] config error:', error);
    return { admin, cfg: null, failed: true as const };
  }
  if (!cfg || !cfg.enabled) return { admin, cfg: null, failed: false as const };
  return { admin, cfg, failed: false as const };
}

function readSession(request: Request): string | null {
  const header = request.headers.get('x-webchat-session')?.trim();
  return isWebchatSessionToken(header) ? header : null;
}

export async function GET(
  request: Request,
  context: { params: Promise<{ token: string }> },
) {
  const { token } = await context.params;
  if (!UUID_RE.test(token)) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }
  const session = readSession(request);
  if (!session) {
    return NextResponse.json({ error: 'Sesión requerida.' }, { status: 400 });
  }

  // Polling del widget (~cada 3 s): presupuesto generoso por sesión,
  // más un tope por IP para que sesiones inventadas no barran la tabla.
  const limit = await checkDistributedRateLimit(`webchat-poll:${session}`, {
    limit: 120,
    windowMs: 60_000,
  });
  if (!limit.success) return rateLimitResponse(limit);
  const ipLimit = await checkDistributedRateLimit(`webchat-poll-ip:${clientIp(request)}`, {
    limit: 600,
    windowMs: 60_000,
  });
  if (!ipLimit.success) return rateLimitResponse(ipLimit);

  const { admin, cfg, failed } = await loadEnabledConfig(token);
  if (failed) return NextResponse.json({ error: 'Error' }, { status: 500 });
  if (!cfg) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  const conv = await findWebchatConversationBySession(
    admin,
    cfg.account_id,
    session,
  );
  if (!conv) {
    return NextResponse.json(
      { error: 'Conversación no encontrada.' },
      { status: 404 },
    );
  }

  const { data, error } = await admin
    .from('messages')
    .select(
      'id, sender_type, content_type, content_text, media_url, interactive_payload, created_at',
    )
    .eq('conversation_id', conv.id)
    .order('created_at', { ascending: true })
    .limit(200);

  if (error) {
    console.error('[webchat/messages] select error:', error);
    return NextResponse.json({ error: 'Error' }, { status: 500 });
  }

  const messages = ((data ?? []) as PublicMessageRow[]).map((row) => ({
    id: row.id,
    sender_type: row.sender_type,
    content_type: row.content_type,
    content_text: row.content_text,
    media_url: row.media_url,
    interactive_payload:
      row.content_type === 'interactive' ? row.interactive_payload : null,
    created_at: row.created_at,
  }));

  return NextResponse.json(
    { messages, status: conv.status },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}

export async function POST(
  request: Request,
  context: { params: Promise<{ token: string }> },
) {
  const { token } = await context.params;
  if (!UUID_RE.test(token)) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }

  const raw = await request.json().catch(() => null);
  if (!raw || typeof raw !== 'object') {
    return NextResponse.json({ error: 'Datos inválidos.' }, { status: 400 });
  }
  const body = raw as Record<string, unknown>;
  const sessionRaw =
    typeof body.session === 'string'
      ? body.session
      : request.headers.get('x-webchat-session');
  if (!isWebchatSessionToken(sessionRaw)) {
    return NextResponse.json({ error: 'Sesión requerida.' }, { status: 400 });
  }
  const session = sessionRaw;

  const ipLimit = await checkDistributedRateLimit(`webchat-msg-ip:${clientIp(request)}`, {
    limit: 60,
    windowMs: 60_000,
  });
  if (!ipLimit.success) return rateLimitResponse(ipLimit);
  const sessionLimit = await checkDistributedRateLimit(`webchat-msg:${session}`, {
    limit: 20,
    windowMs: 60_000,
  });
  if (!sessionLimit.success) return rateLimitResponse(sessionLimit);

  const replyId =
    typeof body.interactive_reply_id === 'string'
      ? body.interactive_reply_id.trim()
      : '';
  const replyTitle =
    typeof body.interactive_reply_title === 'string'
      ? body.interactive_reply_title.trim()
      : '';
  const text =
    typeof body.text === 'string' ? body.text.trim().slice(0, TEXT_MAX) : '';

  const isInteractive = replyId.length > 0;
  if (isInteractive) {
    if (replyId.length > REPLY_MAX || replyTitle.length > REPLY_MAX) {
      return NextResponse.json({ error: 'Opción inválida.' }, { status: 400 });
    }
  } else if (!text) {
    return NextResponse.json(
      { error: 'Escribe un mensaje.' },
      { status: 400 },
    );
  }

  const { admin, cfg, failed } = await loadEnabledConfig(token);
  if (failed) return NextResponse.json({ error: 'Error' }, { status: 500 });
  if (!cfg) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  const conv = await findWebchatConversationBySession(
    admin,
    cfg.account_id,
    session,
  );
  if (!conv) {
    return NextResponse.json(
      { error: 'Conversación no encontrada.' },
      { status: 404 },
    );
  }

  const authorId = await resolveWebchatAuthorId(
    admin,
    cfg.account_id,
    cfg.created_by ?? null,
  );
  if (!authorId) {
    console.error('[webchat/messages] no author for account', cfg.account_id);
    return NextResponse.json({ error: 'Error' }, { status: 500 });
  }

  try {
    await ingestWebchatInbound(
      admin,
      {
        accountId: cfg.account_id,
        authorId,
        contactId: conv.contact_id,
        contactCreated: false,
        conversation: conv,
        input: isInteractive
          ? {
              kind: 'interactive_reply',
              replyId,
              replyTitle: replyTitle || replyId,
            }
          : { kind: 'text', text },
      },
      { background: (task) => after(task) },
    );
    return NextResponse.json({ success: true });
  } catch (err) {
    console.error('[webchat/messages] ingest error:', err);
    return NextResponse.json({ error: 'Error' }, { status: 500 });
  }
}
