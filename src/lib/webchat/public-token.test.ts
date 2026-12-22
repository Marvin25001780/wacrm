import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ maybeSingle: vi.fn() }));

vi.mock('./admin-client', () => ({
  webchatAdmin: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          order: () => ({
            limit: () => ({ maybeSingle: state.maybeSingle }),
          }),
        }),
      }),
    }),
  }),
}));

import { getEnabledWebchatToken } from './public-token';

describe('getEnabledWebchatToken', () => {
  beforeEach(() => {
    state.maybeSingle.mockReset();
  });

  it('devuelve el token del widget habilitado', async () => {
    state.maybeSingle.mockResolvedValue({
      data: { token: 'widget-token' },
      error: null,
    });
    await expect(getEnabledWebchatToken()).resolves.toBe('widget-token');
  });

  it('devuelve null si no hay widget habilitado o la consulta falla', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    state.maybeSingle.mockResolvedValue({ data: null, error: null });
    await expect(getEnabledWebchatToken()).resolves.toBeNull();

    state.maybeSingle.mockResolvedValue({
      data: null,
      error: { message: 'sin conexión' },
    });
    await expect(getEnabledWebchatToken()).resolves.toBeNull();
    spy.mockRestore();
  });
});
