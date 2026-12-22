import { NextResponse } from 'next/server';

import { getEnabledWebchatToken } from '@/lib/webchat/public-token';

// ============================================================
// GET /chatear — enlace corto y estable al widget público de webchat
//
// La landing usa /chatear dentro del launcher flotante y lo comparte
// como enlace. El token real se resuelve en el servidor, así que
// regenerarlo no obliga a cambiar la landing ni un deploy.
// ============================================================

export const dynamic = 'force-dynamic';

const UNAVAILABLE_HTML = `<!doctype html>
<html lang="es">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Chat no disponible | Nexus BPO</title>
  </head>
  <body style="font-family:system-ui,sans-serif;padding:24px;color:#12263d">
    <p>El chat no está disponible en este momento.</p>
    <p>Escríbanos por WhatsApp al <a href="https://wa.me/584222433946">+58 422 2433946</a> o desde el formulario de contacto.</p>
  </body>
</html>`;

export async function GET(request: Request) {
  const token = await getEnabledWebchatToken();
  if (!token) {
    return new NextResponse(UNAVAILABLE_HTML, {
      status: 503,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  }

  const response = NextResponse.redirect(
    new URL(`/webchat/${token}`, request.url),
    307
  );
  response.headers.set('Cache-Control', 'no-store');
  return response;
}
