import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'

import {
  extractTenantSlug,
  isDrostigHost,
  isPublicTenantPath,
} from '@/lib/tenancy/subdomains'

interface TenantAccountRow {
  account_id: string
  account_name: string
  account_slug: string
  is_member: boolean
  role: string | null
  is_active: boolean
}

// Páginas accesibles sin sesión. Todo lo demás (incluidos los módulos
// del CRM y /pos, /drostig-admin) exige usuario autenticado en el proxy.
// Las rutas /api/* no se redirigen aquí: cada endpoint valida sesión o
// secreto por su cuenta (webhooks, portal, pagar, webchat).
const PUBLIC_PAGE_PREFIXES = [
  '/login',
  '/signup',
  '/forgot-password',
  '/join',
  '/portal',
  '/pagar',
  '/webchat',
  '/chatear',
  '/drostig',
  '/cumplimiento',
  '/dpa',
  '/eliminacion-de-datos',
  '/estado-del-sistema',
  '/politicas',
  '/privacidad',
  '/seguridad',
  '/terminos',
] as const

function isPublicPage(pathname: string): boolean {
  if (pathname === '/') return true
  if (pathname.startsWith('/api/')) return true
  // Archivos estáticos de /public (manifest, txt de verificación, etc.).
  const lastSegment = pathname.slice(pathname.lastIndexOf('/') + 1)
  if (lastSegment.includes('.')) return true
  return PUBLIC_PAGE_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  )
}

function errorPage(title: string, message: string): string {
  const safeTitle = title.replace(/[<>&]/g, '')
  const safeMessage = message.replace(/[<>&]/g, '')
  return `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeTitle} · Nexus CRM</title>
</head>
<body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0b1220;color:#e5e7eb;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif">
  <main style="max-width:420px;padding:32px;text-align:center">
    <h1 style="margin:0 0 12px;font-size:22px">${safeTitle}</h1>
    <p style="margin:0;color:#9ca3af;line-height:1.5">${safeMessage}</p>
  </main>
</body>
</html>`
}

function tenantErrorResponse(status: number, message: string, isApi: boolean) {
  if (isApi) {
    return NextResponse.json({ error: message }, { status })
  }
  const title =
    status === 404
      ? 'Negocio no encontrado'
      : status === 403
        ? 'Sin acceso a este negocio'
        : 'Servicio no disponible'
  return new NextResponse(errorPage(title, message), {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  })
}

export async function proxy(request: NextRequest) {
  const earlyPathname = request.nextUrl.pathname
  const earlyHost = request.headers.get('host') ?? request.nextUrl.host

  // Drostig (marketplace publico): drostig.<dominio-base> sirve la PWA
  // publica bajo /drostig/*. No es un negocio del CRM y no requiere
  // sesion; se reescribe la URL sin cambiar el host visible.
  if (isDrostigHost(earlyHost)) {
    const isAsset =
      earlyPathname.startsWith('/_next/') ||
      earlyPathname.startsWith('/api/') ||
      /\.[a-z0-9]+$/i.test(earlyPathname)
    if (!isAsset && !earlyPathname.startsWith('/drostig')) {
      const url = request.nextUrl.clone()
      url.pathname =
        earlyPathname === '/' ? '/drostig' : `/drostig${earlyPathname}`
      return NextResponse.rewrite(url)
    }
    if (isAsset) {
      return NextResponse.next({ request })
    }
  }

  let supabaseResponse = NextResponse.next({ request })

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value))
          supabaseResponse = NextResponse.next({ request })
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          )
        },
      },
    }
  )

  const { data: { user } } = await supabase.auth.getUser()

  // getUser() transparently refreshes an expired access token, which
  // ROTATES the refresh token and writes the new cookies onto
  // `supabaseResponse` via setAll() above. Any response we return in
  // place of `supabaseResponse` (every redirect / JSON branch below)
  // is a fresh object that does NOT carry those Set-Cookie headers, so
  // the rotated token never reaches the browser. The next request then
  // replays the old, now-consumed refresh token, the refresh fails, and
  // the session wedges �?" the user gets a broken reload after idling and
  // can only recover by manually clearing cookies (issue #288). Copy the
  // refreshed cookies onto whatever response we hand back to fix that.
  const withRefreshedCookies = <T extends NextResponse>(response: T): T => {
    supabaseResponse.cookies.getAll().forEach((cookie) => {
      response.cookies.set(cookie)
    })
    return response
  }

  const pathname = request.nextUrl.pathname
  const isApi = pathname.startsWith('/api/')

  // ------------------------------------------------------------
  // Subdominios por negocio (`<slug>.<dominio-base>`)
  //
  // En un subdominio:
  //   - el slug debe existir (404 si no);
  //   - un usuario autenticado debe ser miembro del negocio (403 si no);
  //   - si es miembro, se fija esa cuenta como activa (mismo RPC que
  //     usa el selector de negocio) y el resto de la app sigue igual.
  //
  // Las rutas públicas (portal, pagar, webchat, webhooks) se dejan
  // pasar sin resolver membresía para no romper enlaces públicos.
  // ------------------------------------------------------------
  const tenantSlug = extractTenantSlug(
    request.headers.get('host') ?? request.nextUrl.host,
  )

  if (tenantSlug && !isPublicTenantPath(pathname)) {
    const { data, error } = await supabase.rpc('resolve_account_by_slug', {
      p_slug: tenantSlug,
    })

    if (error) {
      console.error('[proxy] resolve_account_by_slug error:', error)
      const missing =
        error.code === 'PGRST202' || error.code === '42883'
      return withRefreshedCookies(
        tenantErrorResponse(
          missing ? 503 : 500,
          missing
            ? 'Los subdominios todavía no están configurados en este CRM.'
            : 'No se pudo verificar el negocio. Intente nuevamente.',
          isApi,
        ),
      )
    }

    const rows = Array.isArray(data) ? data : data ? [data] : []
    const tenant = rows[0] as TenantAccountRow | undefined

    if (!tenant) {
      return withRefreshedCookies(
        tenantErrorResponse(
          404,
          'El negocio solicitado no existe o cambió de dirección.',
          isApi,
        ),
      )
    }

    if (user && tenant.is_member) {
      if (!tenant.is_active) {
        const { error: switchError } = await supabase.rpc(
          'switch_active_account',
          { p_account_id: tenant.account_id },
        )
        if (switchError) {
          console.error('[proxy] switch_active_account error:', switchError)
          return withRefreshedCookies(
            tenantErrorResponse(
              500,
              'No se pudo activar el negocio. Intente nuevamente.',
              isApi,
            ),
          )
        }
      }

      // La raíz de un subdominio lleva al dashboard del negocio.
      if (pathname === '/') {
        const url = request.nextUrl.clone()
        url.pathname = '/dashboard'
        url.search = ''
        return withRefreshedCookies(NextResponse.redirect(url))
      }
    } else if (user && !tenant.is_member) {
      // Un usuario autenticado que aún no pertenece al negocio solo
      // puede ver la invitación para unirse.
      const exempt =
        pathname === '/join' ||
        pathname.startsWith('/join/') ||
        pathname.startsWith('/auth/') ||
        pathname.startsWith('/api/invitations/') ||
        pathname === '/api/account/invitations/signup'

      if (!exempt) {
        return withRefreshedCookies(
          tenantErrorResponse(
            403,
            'Su cuenta no pertenece a este negocio. Si recibió una invitación, abra el enlace de invitación.',
            isApi,
          ),
        )
      }
    } else if (!user) {
      if (pathname === '/') {
        const url = request.nextUrl.clone()
        url.pathname = '/login'
        url.search = ''
        return withRefreshedCookies(NextResponse.redirect(url))
      }
      // El registro público crea un negocio nuevo; en un subdominio
      // solo permitimos registro con invitación.
      if (
        pathname === '/signup' &&
        !request.nextUrl.searchParams.get('invite')
      ) {
        const url = request.nextUrl.clone()
        url.pathname = '/login'
        url.search = ''
        return withRefreshedCookies(NextResponse.redirect(url))
      }
    }
  }

  // Auth pages - redirect to dashboard if already logged in.
  // Exception: when an invite token is in the query string we
  // send the already-signed-in user to /join/<token> instead so
  // they can accept the invitation in one click. Without this,
  // a forwarded invite link to someone who's already signed in
  // would silently drop them on /dashboard.
  if (user && (
    pathname === '/login' ||
    pathname === '/signup' ||
    pathname === '/forgot-password'
  )) {
    const url = request.nextUrl.clone()
    const inviteToken = request.nextUrl.searchParams.get('invite')
    if (
      inviteToken &&
      (pathname === '/login' ||
        pathname === '/signup')
    ) {
      url.pathname = `/join/${encodeURIComponent(inviteToken)}`
      url.search = ''
    } else {
      url.pathname = '/dashboard'
      url.search = ''
    }
    return withRefreshedCookies(NextResponse.redirect(url))
  }

  // Protected pages - redirect to login if not authenticated.
  // Se protege todo lo que no sea una página pública explícita: así
  // cualquier módulo nuevo del CRM (atc, cobranza, soporte, telefonía,
  // pos, drostig-admin, etc.) nace cerrado sin tocar esta lista.
  if (!user && !isPublicPage(pathname)) {
    const url = request.nextUrl.clone()
    url.pathname = '/login'
    url.search = ''
    return withRefreshedCookies(NextResponse.redirect(url))
  }

  // API routes that need auth (not webhooks)
  if (!user && pathname.startsWith('/api/whatsapp/') &&
      !pathname.includes('/webhook')) {
    return withRefreshedCookies(
      NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    )
  }

  return supabaseResponse
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
}
