import { NextResponse } from 'next/server';

import { requireRole, toErrorResponse } from '@/lib/auth/account';

const DELIVERY_COLUMNS =
  'id, endpoint_id, endpoint_url, event, status, attempt_count, max_attempts, next_attempt_at, last_attempt_at, last_status_code, last_error, delivered_at, created_at, updated_at';

const STATUSES = new Set(['pending', 'success', 'failed']);

function isMissingSchema(error: { code?: string } | null): boolean {
  return (
    error?.code === '42P01' ||
    error?.code === 'PGRST205' ||
    error?.code === '42703'
  );
}

/**
 * GET /api/webhooks/deliveries?endpoint_id=&status=&limit=
 *
 * Historial de entregas de webhooks salientes (admin/owner): estado,
 * intentos, último código HTTP, error y próximo reintento. También
 * devuelve el resumen de conteos por estado.
 */
export async function GET(request: Request) {
  try {
    const ctx = await requireRole('admin');
    const url = new URL(request.url);
    const statusParam = url.searchParams.get('status');
    const endpointId = url.searchParams.get('endpoint_id');
    const rawLimit = Number(url.searchParams.get('limit') ?? 30);
    const limit = Number.isFinite(rawLimit)
      ? Math.min(Math.max(Math.floor(rawLimit), 1), 100)
      : 30;

    let query = ctx.supabase
      .from('webhook_deliveries')
      .select(DELIVERY_COLUMNS)
      .eq('account_id', ctx.accountId)
      .order('created_at', { ascending: false })
      .limit(limit);

    if (statusParam && STATUSES.has(statusParam)) {
      query = query.eq('status', statusParam);
    }
    if (endpointId) {
      query = query.eq('endpoint_id', endpointId);
    }

    const { data, error } = await query;

    if (error) {
      if (isMissingSchema(error)) {
        return NextResponse.json({
          deliveries: [],
          summary: { pending: 0, failed: 0, success: 0 },
          migrationMissing: true,
        });
      }
      console.error('[webhooks/deliveries GET] error:', error.message);
      return NextResponse.json(
        { error: 'No se pudo cargar el historial de entregas.' },
        { status: 500 }
      );
    }

    const countsFor = async (status: 'pending' | 'success' | 'failed') => {
      let countQuery = ctx.supabase
        .from('webhook_deliveries')
        .select('id', { count: 'exact', head: true })
        .eq('account_id', ctx.accountId)
        .eq('status', status);
      if (endpointId) countQuery = countQuery.eq('endpoint_id', endpointId);
      const { count, error: countError } = await countQuery;
      if (countError) {
        console.error('[webhooks/deliveries GET] count error:', countError.message);
        return 0;
      }
      return count ?? 0;
    };

    const [pending, success, failed] = await Promise.all([
      countsFor('pending'),
      countsFor('success'),
      countsFor('failed'),
    ]);

    return NextResponse.json({
      deliveries: data ?? [],
      summary: { pending, failed, success },
      migrationMissing: false,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
