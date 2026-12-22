import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ getEnabledWebchatToken: vi.fn() }));

vi.mock('@/lib/webchat/public-token', () => ({
  getEnabledWebchatToken: h.getEnabledWebchatToken,
}));

import { GET } from './route';

describe('GET /chatear', () => {
  beforeEach(() => {
    h.getEnabledWebchatToken.mockReset();
  });

  it('redirige al widget habilitado sin cachear la respuesta', async () => {
    h.getEnabledWebchatToken.mockResolvedValue('91287616-2fa0-4338-9abd-269550523014');

    const res = await GET(new Request('https://nexusbpo.space/chatear'));

    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toBe(
      'https://nexusbpo.space/webchat/91287616-2fa0-4338-9abd-269550523014'
    );
    expect(res.headers.get('cache-control')).toContain('no-store');
  });

  it('responde 503 con un mensaje claro si no hay widget habilitado', async () => {
    h.getEnabledWebchatToken.mockResolvedValue(null);

    const res = await GET(new Request('https://nexusbpo.space/chatear'));
    const html = await res.text();

    expect(res.status).toBe(503);
    expect(html).toContain('El chat no está disponible');
  });
});
