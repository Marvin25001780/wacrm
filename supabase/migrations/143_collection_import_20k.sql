-- ============================================================
-- 143_collection_import_20k.sql — importaciones de hasta 20.000 filas
--
-- Dos topes de 1.000 frenaban la carga masiva:
--   * PostgREST devuelve como máximo 1.000 filas por SELECT. El
--     commit de pagos leía el lote con un `.select()` sin `.range()`
--     y procesaba solo la primera página, sin avisar.
--   * El commit de cartera hacía todo en una sola transacción; con
--     miles de filas podía agotar el `statement_timeout`.
--
-- Este bloque mueve el commit de pagos a una RPC (sin ida y vuelta
-- por fila) y sube el tiempo máximo de ambos commits. El parser ya
-- acepta 20.000 filas y los endpoints ahora leen por páginas.
-- Idempotente.
-- ============================================================

-- ============================================================
-- 1. Commit de pagos dentro de la base
-- ============================================================
CREATE OR REPLACE FUNCTION public.collection_payment_import_commit(
  p_batch_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET statement_timeout = '300s'
AS $$
DECLARE
  v_account UUID;
  v_status TEXT;
  v_row RECORD;
  v_payment UUID;
  v_amount NUMERIC;
  v_created INTEGER := 0;
  v_errors INTEGER := 0;
  v_total NUMERIC := 0;
  v_installment UUID;
  v_credit UUID;
  v_debtor UUID;
BEGIN
  SELECT account_id, status
    INTO v_account, v_status
    FROM public.collection_payment_imports
   WHERE id = p_batch_id;

  IF v_account IS NULL THEN
    RAISE EXCEPTION 'Lote de pagos no encontrado.'
      USING ERRCODE = 'P0002';
  END IF;

  IF NOT public.is_account_member(v_account, 'agent') THEN
    RAISE EXCEPTION 'No autorizado para importar pagos en esta cuenta.'
      USING ERRCODE = '42501';
  END IF;

  IF v_status <> 'validated' THEN
    RAISE EXCEPTION 'El lote debe estar validado antes de confirmar (estado actual: %).', v_status
      USING ERRCODE = '22023';
  END IF;

  FOR v_row IN
    SELECT *
      FROM public.collection_payment_import_rows
     WHERE batch_id = p_batch_id
       AND status IN ('valid', 'warning')
     ORDER BY row_number
  LOOP
    BEGIN
      v_installment := NULLIF(v_row.normalized->>'installment_id', '')::UUID;
      v_credit := NULLIF(v_row.normalized->>'credit_id', '')::UUID;
      v_debtor := NULLIF(v_row.normalized->>'debtor_id', '')::UUID;
      v_amount := COALESCE((v_row.normalized->>'amount')::NUMERIC, 0);

      IF v_installment IS NULL OR v_credit IS NULL OR v_debtor IS NULL THEN
        RAISE EXCEPTION 'La fila % no tiene una cuota resuelta.', v_row.row_number;
      END IF;
      IF v_amount <= 0 THEN
        RAISE EXCEPTION 'La fila % no tiene un monto válido.', v_row.row_number;
      END IF;

      INSERT INTO public.collection_payments (
        account_id, installment_id, credit_id, debtor_id, amount, paid_at,
        method, reference, source, notes, created_by
      ) VALUES (
        v_account, v_installment, v_credit, v_debtor, v_amount,
        COALESCE(
          NULLIF(v_row.normalized->>'paid_at', '')::DATE,
          CURRENT_DATE
        ),
        NULLIF(v_row.normalized->>'method', ''),
        NULLIF(v_row.normalized->>'reference', ''),
        'import',
        NULLIF(v_row.normalized->>'notes', ''),
        auth.uid()
      )
      RETURNING id INTO v_payment;

      UPDATE public.collection_payment_import_rows
         SET status = 'imported',
             payment_id = v_payment,
             errors = NULL
       WHERE id = v_row.id;

      v_created := v_created + 1;
      v_total := v_total + v_amount;
    EXCEPTION WHEN OTHERS THEN
      v_errors := v_errors + 1;
      UPDATE public.collection_payment_import_rows
         SET status = 'error',
             errors = to_jsonb(ARRAY[SQLERRM])
       WHERE id = v_row.id;
    END;
  END LOOP;

  UPDATE public.collection_payment_imports
     SET status = 'committed',
         committed_at = NOW(),
         summary = jsonb_build_object(
           'created_payments', v_created,
           'total_amount', ROUND(v_total, 2),
           'errors', v_errors,
           'committed_rows', v_created,
           'total_rows', (
             SELECT COUNT(*)
               FROM public.collection_payment_import_rows
              WHERE batch_id = p_batch_id
                AND status IN ('imported', 'error')
           )
         )
   WHERE id = p_batch_id;

  BEGIN
    PERFORM public.collection_recompute_priorities(v_account);
  EXCEPTION WHEN undefined_function THEN
    NULL;
  END;

  RETURN jsonb_build_object(
    'created_payments', v_created,
    'total_amount', ROUND(v_total, 2),
    'errors', v_errors,
    'committed_rows', v_created,
    'total_rows', (
      SELECT COUNT(*)
        FROM public.collection_payment_import_rows
       WHERE batch_id = p_batch_id
         AND status IN ('imported', 'error')
    )
  );
END;
$$;

-- Permite ordenar el lote sin recorrer todas las filas del negocio.
CREATE INDEX IF NOT EXISTS idx_collection_payment_import_rows_order
  ON public.collection_payment_import_rows(batch_id, row_number);

-- ============================================================
-- 2. Más tiempo para el commit de cartera
-- ============================================================
DO $$
BEGIN
  IF to_regprocedure('public.collection_import_commit(uuid)') IS NOT NULL THEN
    EXECUTE 'ALTER FUNCTION public.collection_import_commit(UUID) SET statement_timeout = ''300s''';
  END IF;
END;
$$;

-- ============================================================
-- 3. Permisos
-- ============================================================
GRANT EXECUTE ON FUNCTION public.collection_payment_import_commit(UUID)
  TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
