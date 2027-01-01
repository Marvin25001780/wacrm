import { NextResponse } from 'next/server';

import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { rateLimitResponse, RATE_LIMITS } from "@/lib/rate-limit";
import { checkDistributedRateLimit } from "@/lib/rate-limit-distributed";
import { retryWebhookDelivery } from '@/lib/webhooks/deliver';

/**
 * POST /api/webhooks/deliveries/[id]/retry
 *
 * Reintenta de inmediato una entrega fallida o pendiente (admin/owner).
 * Si vuelve a fallar, queda de nuevo en la cola de reintentos.
 */
export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const ctx = await requireRole('admin');

    const limited = await checkDistributedRateLimit(
      `webhooks-retry:${ctx.userId}`,
      RATE_LIMITS.adminAction
    );
    if (!limited.success) return rateLimitResponse(limited);

    const outcome = await retryWebhookDelivery(ctx.supabase, ctx.accountId, id);

    switch (outcome.kind) {
      case 'ok':
        return NextResponse.json({
          ok: outcome.result.ok,
          delivery: outcome.result,
        });
      case 'not_found':
        return NextResponse.json(
          { error: 'Entrega no encontrada.' },
          { status: 404 }
        );
      case 'migration':
        return NextResponse.json({ error: outcome.message }, { status: 503 });
      case 'already_delivered':
        return NextResponse.json(
          { error: 'Esta entrega ya fue exitosa.' },
          { status: 409 }
        );
      case 'endpoint_unavailable':
        return NextResponse.json({ error: outcome.message }, { status: 409 });
      case 'error':
        return NextResponse.json({ error: outcome.message }, { status: 500 });
    }
  } catch (err) {
    return toErrorResponse(err);
  }
}
