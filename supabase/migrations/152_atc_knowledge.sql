-- ============================================================
-- 152_atc_knowledge.sql — Base de conocimiento validada
--
-- Fase 2 de ATC y Soporte. El agente no debe improvisar: escribe
-- respuestas una vez, un administrador las valida y desde ahí se
-- reutilizan con su versión y su responsable.
--
-- Reglas:
--   * un agente crea borradores y los manda a revisión;
--   * solo administración aprueba o archiva;
--   * cada cambio de contenido sube la versión;
--   * `kb_article_versions` guarda la foto de cada versión, incluso
--     cuando el artículo se aprueba o se archiva;
--   * el motivo (`issue_code`) enlaza el artículo con el catálogo
--     ATC para que la reincidencia y la base hablen el mismo idioma.
--
-- Requiere 150 (catálogo de motivos) y 017 (RLS por cuenta).
-- Idempotente.
-- ============================================================

-- ============================================================
-- 1. Artículos
-- ============================================================

CREATE TABLE IF NOT EXISTS public.kb_articles (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (char_length(btrim(title)) BETWEEN 3 AND 200),
  summary TEXT CHECK (
    summary IS NULL OR char_length(summary) <= 500
  ),
  body TEXT NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 20000),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (
    status IN ('draft', 'in_review', 'approved', 'archived')
  ),
  -- Código del catálogo `atc_issue_codes` (misma cuenta).
  issue_code TEXT CHECK (
    issue_code IS NULL OR char_length(issue_code) <= 80
  ),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL DEFAULT auth.uid(),
  updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  approved_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- Necesario para la FK compuesta del historial.
  CONSTRAINT kb_articles_id_account_key UNIQUE (id, account_id)
);

COMMENT ON TABLE public.kb_articles IS
  'Base de conocimiento ATC: respuestas validadas por negocio.';

CREATE INDEX IF NOT EXISTS idx_kb_articles_board
  ON public.kb_articles(account_id, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_kb_articles_issue
  ON public.kb_articles(account_id, issue_code)
  WHERE issue_code IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_kb_articles_created_by
  ON public.kb_articles(account_id, created_by);

-- ============================================================
-- 2. Historial de versiones
-- ============================================================

CREATE TABLE IF NOT EXISTS public.kb_article_versions (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  article_id UUID NOT NULL,
  version INTEGER NOT NULL CHECK (version >= 1),
  title TEXT NOT NULL,
  summary TEXT,
  body TEXT NOT NULL,
  status TEXT NOT NULL,
  issue_code TEXT,
  changed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (article_id, version),
  CONSTRAINT kb_article_versions_article_account_fkey
    FOREIGN KEY (article_id, account_id)
    REFERENCES public.kb_articles(id, account_id)
    ON DELETE CASCADE
);

COMMENT ON TABLE public.kb_article_versions IS
  'Foto append-only de cada versión de un artículo de conocimiento.';

CREATE INDEX IF NOT EXISTS idx_kb_versions_article
  ON public.kb_article_versions(article_id, version DESC);

-- ============================================================
-- 3. Reglas de versión y aprobación
-- ============================================================

CREATE OR REPLACE FUNCTION public.kb_article_stamp()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.account_id <> OLD.account_id THEN
    RAISE EXCEPTION 'Un artículo no puede cambiar de negocio.'
      USING ERRCODE = 'P0001';
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.updated_by := COALESCE(auth.uid(), NEW.updated_by);
    IF NEW.status = 'approved' THEN
      NEW.approved_by := COALESCE(NEW.approved_by, auth.uid());
      NEW.approved_at := COALESCE(NEW.approved_at, NOW());
    END IF;
    RETURN NEW;
  END IF;

  -- Cambió el contenido: sube la versión.
  IF NEW.title IS DISTINCT FROM OLD.title
     OR NEW.summary IS DISTINCT FROM OLD.summary
     OR NEW.body IS DISTINCT FROM OLD.body
     OR NEW.issue_code IS DISTINCT FROM OLD.issue_code THEN
    NEW.version := OLD.version + 1;
    NEW.updated_by := COALESCE(auth.uid(), NEW.updated_by);
  END IF;

  -- Aprobación y retiro de aprobación.
  IF NEW.status = 'approved' AND OLD.status IS DISTINCT FROM 'approved' THEN
    NEW.approved_by := auth.uid();
    NEW.approved_at := NOW();
  ELSIF NEW.status <> 'approved' AND OLD.status = 'approved' THEN
    NEW.approved_by := NULL;
    NEW.approved_at := NULL;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS kb_article_stamp ON public.kb_articles;
CREATE TRIGGER kb_article_stamp
  BEFORE INSERT OR UPDATE ON public.kb_articles
  FOR EACH ROW EXECUTE FUNCTION public.kb_article_stamp();

DROP TRIGGER IF EXISTS set_updated_at ON public.kb_articles;
CREATE TRIGGER set_updated_at
  BEFORE UPDATE ON public.kb_articles
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- Guarda una foto por versión. Es SECURITY DEFINER para que el
-- agente que edita no necesite permiso de INSERT sobre el historial.
CREATE OR REPLACE FUNCTION public.kb_article_version_snapshot()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.version IS DISTINCT FROM OLD.version THEN
    INSERT INTO public.kb_article_versions (
      account_id, article_id, version, title, summary, body,
      status, issue_code, changed_by
    ) VALUES (
      NEW.account_id, NEW.id, NEW.version, NEW.title, NEW.summary, NEW.body,
      NEW.status, NEW.issue_code, COALESCE(auth.uid(), NEW.updated_by)
    )
    ON CONFLICT (article_id, version) DO NOTHING;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS kb_article_version_snapshot ON public.kb_articles;
CREATE TRIGGER kb_article_version_snapshot
  AFTER INSERT OR UPDATE ON public.kb_articles
  FOR EACH ROW EXECUTE FUNCTION public.kb_article_version_snapshot();

-- ============================================================
-- 4. RLS
-- ============================================================

ALTER TABLE public.kb_articles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kb_article_versions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS kb_articles_select ON public.kb_articles;
DROP POLICY IF EXISTS kb_articles_insert ON public.kb_articles;
DROP POLICY IF EXISTS kb_articles_update ON public.kb_articles;
DROP POLICY IF EXISTS kb_articles_delete ON public.kb_articles;

-- Todos leen lo aprobado; cada autor ve sus borradores; admin ve todo.
CREATE POLICY kb_articles_select ON public.kb_articles
  FOR SELECT USING (
    status = 'approved'
    OR created_by = auth.uid()
    OR is_account_member(account_id, 'admin')
  );

CREATE POLICY kb_articles_insert ON public.kb_articles
  FOR INSERT WITH CHECK (
    (is_account_member(account_id, 'agent')
      AND created_by = auth.uid()
      AND status IN ('draft', 'in_review'))
    OR is_account_member(account_id, 'admin')
  );

CREATE POLICY kb_articles_update ON public.kb_articles
  FOR UPDATE USING (
    is_account_member(account_id, 'admin')
    OR (created_by = auth.uid() AND status IN ('draft', 'in_review'))
  )
  WITH CHECK (
    is_account_member(account_id, 'admin')
    OR (created_by = auth.uid() AND status IN ('draft', 'in_review'))
  );

CREATE POLICY kb_articles_delete ON public.kb_articles
  FOR DELETE USING (is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS kb_article_versions_select ON public.kb_article_versions;

CREATE POLICY kb_article_versions_select ON public.kb_article_versions
  FOR SELECT USING (is_account_member(account_id));

-- ============================================================
-- 5. Permisos
-- ============================================================

GRANT SELECT, INSERT, UPDATE, DELETE ON public.kb_articles TO authenticated;
GRANT SELECT ON public.kb_article_versions TO authenticated;
GRANT ALL ON public.kb_articles, public.kb_article_versions TO service_role;

NOTIFY pgrst, 'reload schema';
