-- ============================================================
-- 162_webhook_deliveries.sql — Bitácora y reintentos de webhooks
-- salientes.
--
-- Cada entrega a un endpoint (`webhook_endpoints`) se registra aquí:
--   * `payload` guarda el sobre firmado (incluido su `id` de dedupe)
--     para que un reintento envíe exactamente el mismo evento.
--   * `status`:
--       - pending: pendiente o esperando el próximo reintento;
--       - success: entregada (2xx);
--       - failed:  agotó los intentos o el endpoint ya no sirve.
--   * `attempt_count` / `max_attempts` y `next_attempt_at` controlan
--     la cola de reintentos con espera creciente (1, 5, 15 y 60 min).
--   * El cron `/api/webhooks/cron` (cada 5 min) reclama las filas
--     vencidas con `claim_due_webhook_deliveries` (SKIP LOCKED) y
--     reintenta la entrega; el panel de Ajustes lista el historial y
--     permite reintentar una entrega fallida a mano.
--   * Si se elimina el endpoint, las entregas se conservan con
--     `endpoint_id = NULL` y la URL de destino como historial.
--
-- RLS: solo admin/owner del negocio leen el historial o marcan un
-- reintento manual; el envío y la reclamación usan service_role.
--
-- Idempotente: se puede re-ejecutar.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.webhook_deliveries (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id        uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  endpoint_id       uuid REFERENCES public.webhook_endpoints(id) ON DELETE SET NULL,
  endpoint_url      text NOT NULL,
  event             text NOT NULL,
  payload           jsonb NOT NULL,
  status            text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'success', 'failed')),
  attempt_count     integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  max_attempts      integer NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 10),
  next_attempt_at   timestamptz,
  last_attempt_at   timestamptz,
  last_status_code  integer,
  last_error        text,
  delivered_at      timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.webhook_deliveries IS
  'Historial de entregas de webhooks salientes con reintentos y último resultado.';
COMMENT ON COLUMN public.webhook_deliveries.payload IS
  'Sobre JSON original (mismo id de dedupe) que se reenvía en cada reintento.';
COMMENT ON COLUMN public.webhook_deliveries.next_attempt_at IS
  'Próximo reintento cuando status = pending.';

CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_account_created
  ON public.webhook_deliveries (account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_endpoint_created
  ON public.webhook_deliveries (endpoint_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_due
  ON public.webhook_deliveries (next_attempt_at)
  WHERE status = 'pending';

ALTER TABLE public.webhook_deliveries ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS webhook_deliveries_select ON public.webhook_deliveries;
CREATE POLICY webhook_deliveries_select ON public.webhook_deliveries
  FOR SELECT TO authenticated
  USING (is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS webhook_deliveries_update ON public.webhook_deliveries;
CREATE POLICY webhook_deliveries_update ON public.webhook_deliveries
  FOR UPDATE TO authenticated
  USING (is_account_member(account_id, 'admin'))
  WITH CHECK (is_account_member(account_id, 'admin'));

GRANT SELECT, UPDATE ON public.webhook_deliveries TO authenticated;
GRANT ALL ON public.webhook_deliveries TO service_role;

DROP TRIGGER IF EXISTS set_updated_at ON public.webhook_deliveries;
CREATE TRIGGER set_updated_at
  BEFORE UPDATE ON public.webhook_deliveries
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- ============================================================
-- Reclamo atómico de entregas vencidas para el cron.
--
-- Empuja `next_attempt_at` 15 minutos hacia adelante al reclamar:
-- si el proceso se cae a mitad de un reintento, la fila vuelve a
-- estar disponible más tarde y nunca la toman dos ejecuciones a la
-- vez (FOR UPDATE SKIP LOCKED).
-- ============================================================
CREATE OR REPLACE FUNCTION public.claim_due_webhook_deliveries(
  p_limit integer DEFAULT 50
)
RETURNS SETOF public.webhook_deliveries
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_limit integer := GREATEST(1, LEAST(COALESCE(p_limit, 50), 200));
BEGIN
  IF auth.role() <> 'service_role' THEN
    RAISE EXCEPTION 'Solo el servicio puede reclamar entregas de webhooks.'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH due AS (
    SELECT d.id
      FROM public.webhook_deliveries d
     WHERE d.status = 'pending'
       AND d.next_attempt_at IS NOT NULL
       AND d.next_attempt_at <= now()
     ORDER BY d.next_attempt_at ASC
     LIMIT v_limit
     FOR UPDATE SKIP LOCKED
  )
  UPDATE public.webhook_deliveries d
     SET next_attempt_at = now() + interval '15 minutes',
         updated_at = now()
    FROM due
   WHERE d.id = due.id
  RETURNING d.*;
END;
$$;

ALTER FUNCTION public.claim_due_webhook_deliveries(integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.claim_due_webhook_deliveries(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.claim_due_webhook_deliveries(integer)
  TO service_role;

NOTIFY pgrst, 'reload schema';
