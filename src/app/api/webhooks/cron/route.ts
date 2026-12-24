import { NextResponse } from 'next/server';

import { checkCronAuth } from '@/lib/cron-auth';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { processDueWebhookDeliveries } from '@/lib/webhooks/deliver';

export const maxDuration = 60;

/**
 * GET /api/webhooks/cron
 *
 * Reintenta las entregas de webhooks salientes vencidas, con espera
 * creciente (1, 5, 15 y 60 min; 5 intentos por entrega). Debe llamarse
 * cada 5 minutos con `x-cron-secret` o
 * `Authorization: Bearer <AUTOMATION_CRON_SECRET>`.
 */
export async function GET(request: Request) {
  const denied = checkCronAuth(request);
  if (denied) return denied;

  try {
    const summary = await processDueWebhookDeliveries(supabaseAdmin(), 50);
    return NextResponse.json({
      ok: true,
      ran_at: new Date().toISOString(),
      ...summary,
    });
  } catch (err) {
    const code = (err as { code?: string } | null)?.code;
    if (
      code === '42883' ||
      code === 'PGRST202' ||
      code === '42P01' ||
      code === 'PGRST205'
    ) {
      return NextResponse.json(
        {
          error:
            'Falta aplicar la migración 162_webhook_deliveries.sql para procesar los reintentos.',
        },
        { status: 503 }
      );
    }
    console.error('[webhooks/cron] error:', err);
    return NextResponse.json(
      { error: 'No se pudieron procesar los reintentos de webhooks.' },
      { status: 500 }
    );
  }
}
