import { NextResponse, after } from 'next/server';
import { webchatAdmin } from '@/lib/webchat/admin-client';
import { validateWebchatSubmission } from '@/lib/webchat/validation';
import { rateLimitResponse } from '@/lib/rate-limit';
import { checkDistributedRateLimit } from '@/lib/rate-limit-distributed';
import {
  createWebchatConversation,
  findOrCreateWebchatContact,
  findWebchatConversationBySession,
  ingestWebchatInbound,
  isWebchatSessionToken,
  newWebchatSessionToken,
  resolveWebchatAuthorId,
} from '@/lib/webchat/conversation';
import { dispatchWebhookEvent } from '@/lib/webhooks/deliver';
import { ensureLeadForContactRow } from '@/lib/leads/ensure-lead';

// ============================================================
// POST /api/webchat/widget/[token]/submit  —  captura pública
//
// Crea (o reanuda) la conversación real de webchat: contacto +
// conversación `channel='webchat'` + mensaje entrante, y dispara
// flujos, automatizaciones y agente de IA igual que el webhook de
// WhatsApp. Mantiene la creación del Lead (source='webchat') una
// sola vez por conversación nueva. Público y sin sesión → cliente
// service-role, límite por IP y sesión anónima aleatoria.
// ============================================================

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function clientIp(request: Request): string {
  const xff = request.headers.get('x-forwarded-for');
  if (xff) return xff.split(',')[0].trim();
  return request.headers.get('x-real-ip') ?? 'unknown';
}

export async function POST(
  request: Request,
  context: { params: Promise<{ token: string }> },
) {
  const { token } = await context.params;
  if (!UUID_RE.test(token)) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }

  const limit = await checkDistributedRateLimit(
    `webchat-submit:${clientIp(request)}`,
    { limit: 10, windowMs: 60_000 },
  );
  if (!limit.success) return rateLimitResponse(limit);

  const raw = await request.json().catch(() => null);
  const parsed = validateWebchatSubmission(raw);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }

  const admin = webchatAdmin();

  const { data: cfg, error: cfgErr } = await admin
    .from('webchat_configs')
    .select('account_id, created_by, enabled')
    .eq('token', token)
    .maybeSingle();

  if (cfgErr) {
    console.error('[webchat/submit] config error:', cfgErr);
    return NextResponse.json({ error: 'Error' }, { status: 500 });
  }
  if (!cfg || !cfg.enabled) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }

  const { name, phone, email, message } = parsed.value;
  if (!message || !message.trim()) {
    return NextResponse.json(
      { error: 'Escribe tu mensaje para iniciar la conversación.' },
      { status: 400 },
    );
  }

  // `leads`/`contacts`/`conversations` exigen un `user_id` NOT NULL.
  const authorId = await resolveWebchatAuthorId(
    admin,
    cfg.account_id,
    cfg.created_by ?? null,
  );
  if (!authorId) {
    console.error('[webchat/submit] no author for account', cfg.account_id);
    return NextResponse.json({ error: 'Error' }, { status: 500 });
  }

  try {
    // Reanudar una sesión existente del mismo widget (si el widget
    // conserva el token de sesión tras recargar).
    const rawBody = raw as Record<string, unknown>;
    const requestedSession = rawBody.session;
    if (isWebchatSessionToken(requestedSession)) {
      const existingConv = await findWebchatConversationBySession(
        admin,
        cfg.account_id,
        requestedSession,
      );
      if (existingConv) {
        await ingestWebchatInbound(
          admin,
          {
            accountId: cfg.account_id,
            authorId,
            contactId: existingConv.contact_id,
            contactCreated: false,
            conversation: existingConv,
            input: { kind: 'text', text: message },
          },
          { background: (task) => after(task) },
        );
        return NextResponse.json({
          success: true,
          session: requestedSession,
        });
      }
    }

    const { contactId, created: contactCreated } =
      await findOrCreateWebchatContact(admin, {
        accountId: cfg.account_id,
        authorId,
        name,
        phone,
        email,
      });

    const session = newWebchatSessionToken();
    const conversation = await createWebchatConversation(admin, {
      accountId: cfg.account_id,
      authorId,
      contactId,
      session,
    });

    // Mantener "un lead por persona": el helper canónico vincula el
    // contacto con su lead (source='webchat') y sincroniza datos.
    try {
      await ensureLeadForContactRow(
        admin,
        cfg.account_id,
        authorId,
        contactId,
        'webchat',
      );
    } catch (leadErr) {
      console.error('[webchat/submit] ensure lead threw:', leadErr);
    }

    await dispatchWebhookEvent(admin, cfg.account_id, 'conversation.created', {
      conversation_id: conversation.id,
      contact_id: contactId,
    });

    await ingestWebchatInbound(
      admin,
      {
        accountId: cfg.account_id,
        authorId,
        contactId,
        contactCreated,
        conversation,
        input: { kind: 'text', text: message },
      },
      { background: (task) => after(task) },
    );

    return NextResponse.json({ success: true, session });
  } catch (err) {
    console.error('[webchat/submit] error:', err);
    return NextResponse.json({ error: 'Error' }, { status: 500 });
  }
}
