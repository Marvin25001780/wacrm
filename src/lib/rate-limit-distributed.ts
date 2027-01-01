/**
 * Limitador de tasa distribuido (respaldo en Supabase).
 *
 * Los endpoints públicos y las API keys se sirven en Vercel, donde
 * cada instancia serverless tiene su propia memoria: el limitador en
 * memoria de `rate-limit.ts` se multiplica por instancia. Esta capa
 * usa la RPC atómica `consume_rate_limit` (migración 179) para
 * compartir el contador entre todas las instancias.
 *
 * La clave se envía como SHA-256 para no guardar IPs, tokens ni
 * identificadores en claro en la base de datos.
 *
 * Si la base de datos no responde, cae al limitador en memoria para
 * no dejar el endpoint sin ningún tope (disponibilidad + defensa).
 */

import { createHash } from 'node:crypto';

import {
  checkRateLimit,
  type RateLimitOptions,
  type RateLimitResult,
} from '@/lib/rate-limit';

export interface RateLimitRpcResult {
  data: unknown;
  error: unknown;
}

export interface RateLimitRpcClient {
  rpc: (
    fn: string,
    args: Record<string, unknown>,
  ) => PromiseLike<RateLimitRpcResult> | RateLimitRpcResult;
}

let rpcClientPromise: Promise<RateLimitRpcClient | null> | null = null;

async function getRpcClient(): Promise<RateLimitRpcClient | null> {
  if (!rpcClientPromise) {
    rpcClientPromise = (async () => {
      try {
        const { supabaseAdmin } = await import('@/lib/flows/admin-client');
        return supabaseAdmin() as unknown as RateLimitRpcClient;
      } catch (err) {
        console.error('[rate-limit] sin cliente service_role:', err);
        return null;
      }
    })();
  }
  return rpcClientPromise;
}

function hashKey(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}

export async function checkDistributedRateLimit(
  key: string,
  options: RateLimitOptions,
  clientOverride?: RateLimitRpcClient,
): Promise<RateLimitResult> {
  const isTest = process.env.NODE_ENV === 'test' || Boolean(process.env.VITEST);
  const admin = clientOverride ?? (isTest ? null : await getRpcClient());

  if (!admin || typeof admin.rpc !== 'function') {
    return checkRateLimit(key, options);
  }

  try {
    const windowSeconds = Math.max(1, Math.ceil(options.windowMs / 1000));
    const { data, error } = await admin.rpc('consume_rate_limit', {
      p_key: hashKey(key),
      p_limit: options.limit,
      p_window_seconds: windowSeconds,
    });
    if (error) throw error;

    const row = (Array.isArray(data) ? data[0] : data) as
      | Record<string, unknown>
      | null
      | undefined;
    if (!row || typeof row.allowed !== 'boolean') {
      throw new Error('respuesta inválida de consume_rate_limit');
    }

    const reset = new Date(String(row.reset_at)).getTime();
    const remaining = Number(row.remaining);
    return {
      success: row.allowed,
      remaining: Number.isFinite(remaining) ? remaining : 0,
      reset: Number.isFinite(reset) ? reset : Date.now() + options.windowMs,
      limit: options.limit,
    };
  } catch (err) {
    console.error('[rate-limit] fallback en memoria:', err);
    return checkRateLimit(key, options);
  }
}
