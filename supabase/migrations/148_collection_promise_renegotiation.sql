-- ============================================================
-- 148_collection_promise_renegotiation.sql — renegociación trazable de PTP
--
-- Una PTP aceptada no se reescribe (146). Si el deudor no puede
-- cumplir, se crea un acuerdo nuevo y el anterior queda cerrado y
-- enlazado con `renegotiated_from`. Así se responde "¿de dónde salió
-- este acuerdo?" sin perder el historial ni la firma anterior.
--
-- Reglas:
--   * el acuerdo anterior debe ser del mismo negocio, deudor y crédito;
--   * solo se renegocia una PTP abierta (pending/partial) o rota;
--     una cumplida o cancelada ya no se renegocia;
--   * un acuerdo solo puede ser reemplazado una vez;
--   * el anterior se cierra: `broken` si ya venció, `cancelled` si
--     seguía vigente; si ya estaba rota, se queda rota;
--   * el portal no interviene: renegociar es una acción interna del
--     equipo, con el mismo permiso que registrar una gestión.
--
-- Requiere 074, 131 y 146. Idempotente.
-- ============================================================

-- ============================================================
-- 1. Enlace al acuerdo anterior
-- ============================================================
ALTER TABLE public.collection_promises
  ADD COLUMN IF NOT EXISTS renegotiated_from UUID
    REFERENCES public.collection_promises(id) ON DELETE SET NULL;

ALTER TABLE public.collection_promises
  DROP CONSTRAINT IF EXISTS collection_promises_not_self_renegotiated;
ALTER TABLE public.collection_promises
  ADD CONSTRAINT collection_promises_not_self_renegotiated
  CHECK (renegotiated_from IS NULL OR renegotiated_from <> id);

-- Un acuerdo no puede tener dos sucesores: la cadena es una línea.
CREATE UNIQUE INDEX IF NOT EXISTS idx_collection_promises_renegotiated_from
  ON public.collection_promises(renegotiated_from)
  WHERE renegotiated_from IS NOT NULL;

-- ============================================================
-- 2. Guarda de integridad
--
-- El enlace se puede escribir por PostgREST (la política de INSERT
-- permite agentes), así que la comprobación no vive solo en la RPC.
-- ============================================================
CREATE OR REPLACE FUNCTION public.collection_promise_renegotiation_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_prev public.collection_promises;
BEGIN
  IF NEW.renegotiated_from IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.renegotiated_from = NEW.id THEN
    RAISE EXCEPTION 'Un acuerdo no puede reemplazarse a sí mismo.'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_prev
    FROM public.collection_promises
   WHERE id = NEW.renegotiated_from;

  IF v_prev.id IS NULL THEN
    RAISE EXCEPTION 'El acuerdo anterior no existe.' USING ERRCODE = 'P0001';
  END IF;

  IF v_prev.account_id <> NEW.account_id
     OR v_prev.debtor_id <> NEW.debtor_id
     OR v_prev.credit_id <> NEW.credit_id THEN
    RAISE EXCEPTION 'El acuerdo anterior no pertenece al mismo deudor y crédito.'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_prev.status NOT IN ('pending', 'partial', 'broken') THEN
    RAISE EXCEPTION 'El acuerdo anterior ya está cerrado como %; no se renegocia.',
      v_prev.status
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS collection_promise_renegotiation_guard
  ON public.collection_promises;
CREATE TRIGGER collection_promise_renegotiation_guard
  BEFORE INSERT OR UPDATE OF renegotiated_from
  ON public.collection_promises
  FOR EACH ROW EXECUTE FUNCTION public.collection_promise_renegotiation_guard();

-- ============================================================
-- 3. Renegociar desde la consola
--
-- Crea el acuerdo nuevo y cierra el anterior en la misma transacción.
-- La fecha se valida con la zona del negocio, no con la del servidor.
-- ============================================================
CREATE OR REPLACE FUNCTION public.collection_renegotiate_promise(
  p_promise_id UUID,
  p_amount NUMERIC,
  p_due_date DATE,
  p_notes TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_prev public.collection_promises;
  v_next public.collection_promises;
  v_tz TEXT;
  v_today DATE;
  v_status TEXT;
  v_note TEXT;
BEGIN
  IF p_promise_id IS NULL
     OR p_amount IS NULL OR p_amount <= 0
     OR p_due_date IS NULL THEN
    RAISE EXCEPTION 'Datos del acuerdo incompletos.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_prev
    FROM public.collection_promises
   WHERE id = p_promise_id
   FOR UPDATE;

  IF v_prev.id IS NULL THEN
    RAISE EXCEPTION 'El acuerdo no existe.' USING ERRCODE = 'P0002';
  END IF;

  IF NOT public.is_account_member(v_prev.account_id, 'agent') THEN
    RAISE EXCEPTION 'No perteneces a este negocio.' USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.collection_promises s
     WHERE s.renegotiated_from = v_prev.id
  ) THEN
    RAISE EXCEPTION 'Este acuerdo ya fue renegociado.' USING ERRCODE = 'P0001';
  END IF;

  IF v_prev.status NOT IN ('pending', 'partial', 'broken') THEN
    RAISE EXCEPTION 'No se puede renegociar un acuerdo %.', v_prev.status
      USING ERRCODE = 'P0001';
  END IF;

  SELECT COALESCE(NULLIF(btrim(s.timezone), ''), 'America/Caracas')
    INTO v_tz
    FROM public.collection_settings s
   WHERE s.account_id = v_prev.account_id;
  v_tz := COALESCE(v_tz, 'America/Caracas');

  BEGIN
    v_today := (NOW() AT TIME ZONE v_tz)::DATE;
  EXCEPTION WHEN OTHERS THEN
    v_tz := 'America/Caracas';
    v_today := (NOW() AT TIME ZONE v_tz)::DATE;
  END;

  IF p_due_date < v_today THEN
    RAISE EXCEPTION 'La nueva fecha no puede estar en el pasado.'
      USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.collection_promises (
    account_id,
    debtor_id,
    credit_id,
    amount,
    due_date,
    channel,
    notes,
    created_by,
    renegotiated_from
  )
  VALUES (
    v_prev.account_id,
    v_prev.debtor_id,
    v_prev.credit_id,
    p_amount,
    p_due_date,
    v_prev.channel,
    NULLIF(left(btrim(COALESCE(p_notes, '')), 2000), ''),
    auth.uid(),
    v_prev.id
  )
  RETURNING * INTO v_next;

  v_status := CASE
    WHEN v_prev.status = 'broken' THEN 'broken'
    WHEN v_prev.due_date < v_today THEN 'broken'
    ELSE 'cancelled'
  END;

  v_note := left(
    COALESCE(NULLIF(btrim(v_prev.notes), '') || E'\n', '')
      || 'Renegociada el ' || to_char(v_today, 'DD/MM/YYYY')
      || '; reemplazada por el acuerdo ' || v_next.id::text,
    2000
  );

  UPDATE public.collection_promises
     SET status = v_status,
         resolved_at = COALESCE(v_prev.resolved_at, NOW()),
         notes = v_note,
         updated_at = NOW()
   WHERE id = v_prev.id;

  RETURN jsonb_build_object(
    'promise_id', v_next.id,
    'renegotiated_from', v_prev.id,
    'previous_status', v_status,
    'amount', v_next.amount,
    'due_date', v_next.due_date
  );
END;
$$;

COMMENT ON FUNCTION public.collection_renegotiate_promise(UUID, NUMERIC, DATE, TEXT) IS
  'Crea un acuerdo nuevo enlazado al anterior y cierra el anterior; conserva el historial.';

-- ============================================================
-- 4. Permisos
-- ============================================================
REVOKE ALL ON FUNCTION public.collection_renegotiate_promise(UUID, NUMERIC, DATE, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.collection_promise_renegotiation_guard() FROM PUBLIC;

ALTER FUNCTION public.collection_renegotiate_promise(UUID, NUMERIC, DATE, TEXT) OWNER TO postgres;
ALTER FUNCTION public.collection_promise_renegotiation_guard() OWNER TO postgres;

GRANT EXECUTE ON FUNCTION public.collection_renegotiate_promise(UUID, NUMERIC, DATE, TEXT)
  TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';

-- ============================================================
-- Rollback
--
--   DROP TRIGGER IF EXISTS collection_promise_renegotiation_guard
--     ON public.collection_promises;
--   DROP FUNCTION IF EXISTS public.collection_promise_renegotiation_guard();
--   DROP FUNCTION IF EXISTS public.collection_renegotiate_promise(UUID, NUMERIC, DATE, TEXT);
--   DROP INDEX IF EXISTS public.idx_collection_promises_renegotiated_from;
--   ALTER TABLE public.collection_promises
--     DROP CONSTRAINT IF EXISTS collection_promises_not_self_renegotiated;
--   ALTER TABLE public.collection_promises
--     DROP COLUMN IF EXISTS renegotiated_from;
--   NOTIFY pgrst, 'reload schema';
-- ============================================================
