import { beforeEach, describe, expect, it, vi } from 'vitest';

import { __resetRateLimitForTests } from './rate-limit';
import {
  checkDistributedRateLimit,
  type RateLimitRpcClient,
} from './rate-limit-distributed';

const OPTS = { limit: 5, windowMs: 60_000 };

describe('checkDistributedRateLimit', () => {
  beforeEach(() => {
    __resetRateLimitForTests();
  });

  it('usa la RPC consume_rate_limit con la clave hasheada', async () => {
    const rpc = vi.fn(async () => ({
      data: [
        {
          allowed: true,
          remaining: 4,
          reset_at: new Date(Date.now() + 60_000).toISOString(),
          limit_value: 5,
        },
      ],
      error: null,
    }));
    const result = await checkDistributedRateLimit(
      'public-lead:190.1.2.3',
      OPTS,
      { rpc } as unknown as RateLimitRpcClient,
    );

    expect(rpc).toHaveBeenCalledTimes(1);
    const [fn, args] = rpc.mock.calls[0] as unknown as [
      string,
      Record<string, unknown>,
    ];
    expect(fn).toBe('consume_rate_limit');
    expect(args.p_limit).toBe(5);
    expect(args.p_window_seconds).toBe(60);
    expect(String(args.p_key)).toMatch(/^[0-9a-f]{64}$/);
    expect(String(args.p_key)).not.toContain('190.1.2.3');
    expect(result).toMatchObject({ success: true, remaining: 4, limit: 5 });
  });

  it('respeta el rechazo de la RPC', async () => {
    const rpc = vi.fn(async () => ({
      data: [
        {
          allowed: false,
          remaining: 0,
          reset_at: new Date(Date.now() + 30_000).toISOString(),
          limit_value: 5,
        },
      ],
      error: null,
    }));
    const result = await checkDistributedRateLimit(
      'webchat-submit:1.2.3.4',
      OPTS,
      { rpc } as unknown as RateLimitRpcClient,
    );
    expect(result.success).toBe(false);
    expect(result.remaining).toBe(0);
    expect(result.reset).toBeGreaterThan(Date.now());
  });

  it('cae al limitador en memoria si la RPC falla', async () => {
    const rpc = vi.fn(async () => ({
      data: null,
      error: { message: 'db caida' },
    }));
    const client = { rpc } as unknown as RateLimitRpcClient;
    const first = await checkDistributedRateLimit('portal:1.2.3.4', OPTS, client);
    const second = await checkDistributedRateLimit('portal:1.2.3.4', OPTS, client);
    expect(first.success).toBe(true);
    expect(second.remaining).toBe(3);
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it('en entorno de pruebas sin cliente usa la memoria', async () => {
    const result = await checkDistributedRateLimit('apikey:test', OPTS);
    expect(result).toMatchObject({ success: true, remaining: 4, limit: 5 });
  });
});
