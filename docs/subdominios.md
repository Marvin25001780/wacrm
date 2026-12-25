# Subdominios por negocio

Cada negocio (`accounts`) tiene un `slug` único y puede entrar por
`https://<slug>.<dominio-base>` (por ejemplo
`https://mi-negocio.nexusbpo.space`). El dominio base se configura con
`NEXT_PUBLIC_ROOT_DOMAIN`; si no se define, se usa `nexusbpo.space`.

## Qué hace

- **Migración 165** (`supabase/migrations/165_account_subdomains.sql`):
  agrega `accounts.slug`, rellena los negocios existentes (un slug
  automático a partir del nombre; `Centro 1` → `centro-1`), crea el
  trigger que asigna slug a los negocios nuevos y la RPC
  `resolve_account_by_slug`.
- **Proxy** (`src/proxy.ts`, antes `middleware.ts`):
  - Resuelve el negocio por el host `slug.<dominio-base>`.
  - Si el slug no existe → `404` (HTML en páginas, JSON en `/api/*`).
  - Usuario autenticado **miembro** del negocio → si esa cuenta no es
    la activa, la activa con `switch_active_account` (la misma RPC que
    usa el selector de negocio) y deja pasar la petición.
  - Usuario autenticado **no miembro** → `403`; solo se permiten
    `/join/*`, `/auth/*`, `/api/invitations/*` y
    `/api/account/invitations/signup`.
  - Visitante anónimo → `/` redirige a `/login`; `/signup` sin
    invitación redirige a `/login`; `/signup?invite=...` sí funciona.
  - Rutas públicas (`/portal`, `/pagar`, `/webchat`, `/chatear`,
    `/api/webhooks/*`, `/api/whatsapp/webhook`, `/api/portal/*`,
    `/api/pagar/*`, `/api/webchat/*`, `/api/email/webhook`) pasan sin
    resolver membresía.
  - Si la migración 165 todavía no está aplicada y alguien entra por un
    subdominio, responde `503` con un mensaje claro. El dominio raíz
    sigue funcionando normal.
- **Configuración**: en la barra lateral → nombre del negocio →
  **Editar negocio** → **Dirección web (subdominio)**. Solo admin+.
  `PATCH /api/account` acepta `{ name?, slug? }`, valida formato y
  reservados, y responde `409` si el slug ya está en uso.
- **RLS**: no cambia. Todas las políticas siguen ancladas a
  `profiles.account_id` (la cuenta activa); el subdominio solo decide
  cuál es la cuenta activa del miembro que entra.

## Activación en producción

1. Aplicar la migración 165 en Supabase (SQL Editor).
2. DNS en Namecheap (**Domain List → Manage → Advanced DNS**) — si el
   dominio usa los nameservers de Vercel, Vercel agrega los registros
   automáticamente al añadir el dominio:
   - Tipo `CNAME`, Host `*`, Value `cname.vercel-dns.com` (o el valor
     que indique Vercel), TTL Automático.
   - Si elige la base `cliente.nexusbpo.space`:
     - CNAME Host `cliente` → `cname.vercel-dns.com`
     - CNAME Host `*.cliente` → `cname.vercel-dns.com`
3. En Vercel → proyecto `wacrm` → **Settings → Domains**, añadir
   `*.nexusbpo.space` (o `*.cliente.nexusbpo.space`) y verificar.
   El dominio raíz `nexusbpo.space` ya existe y no se toca.
4. Si el dominio base **no** es `nexusbpo.space`: definir en Vercel
   (Production) `NEXT_PUBLIC_ROOT_DOMAIN=cliente.nexusbpo.space` y
   volver a desplegar (es variable pública, se incrusta en el cliente).
   Con `nexusbpo.space` no hace falta definirla (es el valor por
   defecto).
5. Supabase → **Authentication → URL Configuration → Redirect URLs**:
   añadir `https://*.nexusbpo.space/**` (o
   `https://*.cliente.nexusbpo.space/**`) para que la recuperación de
   contraseña y callbacks funcionen también desde subdominios.
6. Abrir `https://<slug>.nexusbpo.space` y verificar login y datos.

## Notas

- Cambiar el slug invalida la dirección anterior de inmediato. Si se
  hace desde el propio subdominio, la interfaz redirige al nuevo host.
- En un subdominio, el negocio queda fijado: para cambiar de negocio se
  vuelve al dominio raíz o se entra por el subdominio del otro negocio.
- Los enlaces de invitación siguen emitiéndose en el dominio raíz
  (`NEXT_PUBLIC_SITE_URL` / host actual); funcionan igual.
- Los negocios nuevos reciben su slug automáticamente al crearse.
