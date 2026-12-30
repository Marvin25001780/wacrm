-- ============================================================
-- 169_reserve_drostig_slug.sql — Reserva el subdominio `drostig`
--
-- `drostig.nexusbpo.space` queda reservado para la PWA pública de
-- Drostig. Ningún negocio puede usar `drostig` como slug.
--
-- Lista espejo en `src/lib/tenancy/subdomains.ts`.
-- Idempotente.
-- ============================================================

CREATE OR REPLACE FUNCTION public.is_reserved_account_slug(p_slug TEXT)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT lower(coalesce(p_slug, '')) = ANY (ARRAY[
    'www', 'api', 'app', 'admin', 'cliente', 'clientes', 'soporte',
    'portal', 'webchat', 'pagar', 'chatear', 'login', 'signup',
    'forgot-password', 'join', 'settings', 'dashboard', 'auth',
    'supabase', 'static', 'assets', 'mail', 'smtp', 'imap', 'ftp',
    'cdn', 'blog', 'help', 'ayuda', 'status', 'staging', 'dev',
    'test', 'crm', 'nexus', 'nexusbpo', 'drostig'
  ]);
$$;

NOTIFY pgrst, 'reload schema';
