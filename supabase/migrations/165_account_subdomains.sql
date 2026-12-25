-- ============================================================
-- 165_account_subdomains.sql — subdominios por negocio
--
-- Agrega `accounts.slug` (único, en minúsculas) para resolver un
-- negocio desde el hostname (`<slug>.<dominio-base>`) y expone un
-- RPC de solo lectura que usa el middleware.
--
-- No cambia el modelo de tenancy: `profiles.account_id` sigue
-- siendo la cuenta activa y todas las policies RLS existentes se
-- mantienen sin cambios.
--
-- Idempotente — seguro de ejecutar varias veces.
-- ============================================================

ALTER TABLE public.accounts
  ADD COLUMN IF NOT EXISTS slug TEXT;

-- Convierte un nombre libre en un slug DNS válido:
-- minúsculas, sin acentos, separado por guiones.
CREATE OR REPLACE FUNCTION public.normalize_account_slug(p_name TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT trim(both '-' from
    regexp_replace(
      lower(translate(coalesce(p_name, ''),
        'áàäâãéèëêíìïîóòöôõúùüûñç',
        'aaaaaeeeeiiiiooooouuuunc')),
      '[^a-z0-9]+', '-', 'g'
    )
  );
$$;

-- Nombres que no pueden usarse como subdominio de un negocio.
-- Lista espejo en `src/lib/tenancy/subdomains.ts`.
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
    'test', 'crm', 'nexus', 'nexusbpo'
  ]);
$$;

-- Genera un slug único a partir del nombre. Se usa al crear un
-- negocio (trigger) y al rellenar los negocios existentes.
CREATE OR REPLACE FUNCTION public.generate_unique_account_slug(p_name TEXT)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_base TEXT;
  v_candidate TEXT;
  v_suffix INTEGER := 2;
BEGIN
  v_base := left(public.normalize_account_slug(p_name), 32);
  v_base := trim(both '-' from v_base);
  IF v_base = '' THEN
    v_base := 'negocio';
  ELSIF length(v_base) < 2 THEN
    v_base := left(v_base, 25) || '-crm';
  END IF;
  IF public.is_reserved_account_slug(v_base) THEN
    v_base := left(v_base, 27) || '-crm';
  END IF;

  v_candidate := v_base;
  WHILE EXISTS (SELECT 1 FROM public.accounts WHERE slug = v_candidate) LOOP
    v_candidate := left(v_base, 24) || '-' || v_suffix::text;
    v_suffix := v_suffix + 1;
  END LOOP;

  RETURN v_candidate;
END;
$$;

-- Trigger: cualquier INSERT que no traiga slug (handle_new_user,
-- create_workspace, scripts) recibe uno único automáticamente.
CREATE OR REPLACE FUNCTION public.set_account_slug_default()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.slug IS NOT NULL THEN
    NEW.slug := lower(btrim(NEW.slug));
  END IF;
  IF NEW.slug IS NULL OR NEW.slug = '' THEN
    NEW.slug := public.generate_unique_account_slug(NEW.name);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS set_account_slug_default ON public.accounts;
CREATE TRIGGER set_account_slug_default
  BEFORE INSERT ON public.accounts
  FOR EACH ROW EXECUTE FUNCTION public.set_account_slug_default();

-- Rellenar negocios existentes (antes de crear el índice único).
DO $$
DECLARE
  r RECORD;
  v_slug TEXT;
BEGIN
  FOR r IN
    SELECT id, name
    FROM public.accounts
    WHERE slug IS NULL OR btrim(slug) = ''
    ORDER BY created_at, id
  LOOP
    v_slug := public.generate_unique_account_slug(r.name);
    UPDATE public.accounts SET slug = v_slug WHERE id = r.id;
  END LOOP;
END $$;

-- Normalizar cualquier slug existente a minúsculas antes del CHECK.
UPDATE public.accounts
   SET slug = lower(btrim(slug))
 WHERE slug IS NOT NULL AND slug <> lower(btrim(slug));

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'accounts_slug_format_chk'
      AND conrelid = 'public.accounts'::regclass
  ) THEN
    ALTER TABLE public.accounts
      ADD CONSTRAINT accounts_slug_format_chk
      CHECK (
        slug ~ '^[a-z0-9][a-z0-9-]{0,30}[a-z0-9]$'
        AND NOT public.is_reserved_account_slug(slug)
      );
  END IF;
END $$;

ALTER TABLE public.accounts ALTER COLUMN slug SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_accounts_slug_unique
  ON public.accounts (slug);

-- RPC usada por el middleware en cada request de subdominio.
-- Devuelve el negocio por slug exacto y si el usuario autenticado
-- es miembro / lo tiene activo. No revela listados: solo responde
-- para el slug consultado. `auth.uid()` es NULL para anónimos.
CREATE OR REPLACE FUNCTION public.resolve_account_by_slug(p_slug TEXT)
RETURNS TABLE (
  account_id UUID,
  account_name TEXT,
  account_slug TEXT,
  is_member BOOLEAN,
  role TEXT,
  is_active BOOLEAN
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    a.id,
    a.name,
    a.slug,
    EXISTS (
      SELECT 1
      FROM public.account_members m
      WHERE m.account_id = a.id AND m.user_id = auth.uid()
    ) AS is_member,
    (
      SELECT m.role::text
      FROM public.account_members m
      WHERE m.account_id = a.id AND m.user_id = auth.uid()
      LIMIT 1
    ) AS role,
    EXISTS (
      SELECT 1
      FROM public.profiles p
      WHERE p.user_id = auth.uid() AND p.account_id = a.id
    ) AS is_active
  FROM public.accounts a
  WHERE a.slug = lower(btrim(p_slug))
  LIMIT 1;
$$;

ALTER FUNCTION public.resolve_account_by_slug(TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.resolve_account_by_slug(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.resolve_account_by_slug(TEXT) TO anon, authenticated;

-- Las funciones auxiliares no necesitan ser invocables por clientes.
REVOKE ALL ON FUNCTION public.generate_unique_account_slug(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.set_account_slug_default() FROM PUBLIC;
ALTER FUNCTION public.generate_unique_account_slug(TEXT) OWNER TO postgres;
ALTER FUNCTION public.set_account_slug_default() OWNER TO postgres;

COMMENT ON COLUMN public.accounts.slug IS
  'Subdominio único del negocio (minúsculas, [a-z0-9-], 2-32 caracteres).';
