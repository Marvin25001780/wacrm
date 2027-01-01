-- ============================================================
-- 179_distributed_rate_limits.sql
--
-- Limitador de tasa distribuido (compartido entre instancias
-- serverless). Antes los límites vivían en la memoria de cada
-- proceso: en Vercel cada instancia tenía su propio contador y una
-- misma IP podía multiplicar el límite real.
--
-- - Tabla interna `rate_limit_buckets` con RLS activo y sin
--   políticas: solo se accede vía `consume_rate_limit`
--   (SECURITY DEFINER) o `service_role`.
-- - RPC atómica `consume_rate_limit(p_key, p_limit, p_window_seconds)`:
--   UPSERT sobre la clave; devuelve si la petición pasa, cuántas
--   quedan y cuándo se reinicia la ventana.
-- - Solo `service_role` puede ejecutar la RPC; `anon` y
--   `authenticated` no. La clave que envía el servidor es un hash
--   SHA-256 (no se guardan IPs ni tokens en claro).
--
-- Idempotente: CREATE TABLE/INDEX IF NOT EXISTS, CREATE OR REPLACE.
-- ============================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.rate_limit_buckets (
  bucket_key text PRIMARY KEY,
  window_start timestamptz NOT NULL DEFAULT now(),
  hits integer NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL
);

ALTER TABLE public.rate_limit_buckets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.rate_limit_buckets FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.rate_limit_buckets TO service_role;

CREATE INDEX IF NOT EXISTS rate_limit_buckets_expires_idx
  ON public.rate_limit_buckets (expires_at);

CREATE OR REPLACE FUNCTION public.consume_rate_limit(
  p_key text,
  p_limit integer,
  p_window_seconds integer
)
RETURNS TABLE (
  allowed boolean,
  remaining integer,
  reset_at timestamptz,
  limit_value integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_row public.rate_limit_buckets%ROWTYPE;
BEGIN
  IF p_key IS NULL OR length(p_key) = 0 OR length(p_key) > 200 THEN
    RAISE EXCEPTION 'Clave de límite inválida.' USING ERRCODE = '22023';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 100000
     OR p_window_seconds IS NULL OR p_window_seconds < 1 OR p_window_seconds > 86400 THEN
    RAISE EXCEPTION 'Parámetros de límite inválidos.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.rate_limit_buckets AS b (bucket_key, window_start, hits, expires_at)
  VALUES (p_key, v_now, 1, v_now + make_interval(secs => p_window_seconds))
  ON CONFLICT (bucket_key) DO UPDATE
    SET window_start = CASE WHEN b.expires_at <= v_now THEN v_now ELSE b.window_start END,
        hits = CASE WHEN b.expires_at <= v_now THEN 1 ELSE b.hits + 1 END,
        expires_at = CASE WHEN b.expires_at <= v_now
                          THEN v_now + make_interval(secs => p_window_seconds)
                          ELSE b.expires_at END
  RETURNING * INTO v_row;

  -- Limpieza oportunista (~1% de las llamadas) de cubetas vencidas.
  IF random() < 0.01 THEN
    DELETE FROM public.rate_limit_buckets
     WHERE expires_at < v_now - interval '1 hour';
  END IF;

  RETURN QUERY
  SELECT
    v_row.hits <= p_limit,
    GREATEST(p_limit - v_row.hits, 0),
    v_row.expires_at,
    p_limit;
END;
$$;

REVOKE ALL ON FUNCTION public.consume_rate_limit(text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_rate_limit(text, integer, integer) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
