import { NextResponse } from 'next/server';

import { supabaseAdmin } from '@/lib/ai/admin-client';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { resolveRecordingAccessUrl } from '@/lib/telephony/recording-url';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/telephony/calls/[id]/recording
 *
 * Valida la sesión y que la llamada pertenezca a la cuenta activa
 * (RLS + account_id). Después firma una URL temporal del bucket
 * privado `recordings` y redirige a ella.
 *
 * El bucket es privado: la URL pública directa ya no sirve, y este
 * endpoint es la única puerta para el reproductor del CRM.
 */
export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requireRole('agent');
    const { id } = await context.params;

    const { data, error } = await ctx.supabase
      .from('call_sessions')
      .select('id, recording_url')
      .eq('id', id)
      .eq('account_id', ctx.accountId)
      .maybeSingle<{ id: string; recording_url: string | null }>();
    if (error) throw error;
    if (!data?.recording_url) {
      return NextResponse.json(
        { error: 'La llamada no tiene grabación.' },
        { status: 404 }
      );
    }

    const signed = await resolveRecordingAccessUrl(
      supabaseAdmin(),
      data.recording_url,
      3600
    );
    if (!signed.url) {
      console.error(
        '[telephony] no se pudo firmar la grabación:',
        id,
        signed.error
      );
      return NextResponse.json(
        { error: 'No se pudo acceder a la grabación.' },
        { status: 502 }
      );
    }

    const response = NextResponse.redirect(signed.url, 302);
    response.headers.set('Cache-Control', 'private, no-store');
    response.headers.set('Referrer-Policy', 'no-referrer');
    return response;
  } catch (err) {
    return toErrorResponse(err);
  }
}
