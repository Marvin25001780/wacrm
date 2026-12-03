-- ============================================================
-- 142_collection_money_corrections.sql — anular pagos y comprobantes
--
-- Un pago mal aplicado no tenía vuelta atrás: la bandeja avisaba
-- "esta acción no se puede deshacer" y la ficha del deudor solo
-- listaba el historial. Con los cobros en bolívares (141) una tasa
-- equivocada dejaba la cartera descuadrada para siempre.
--
-- Este bloque agrega:
--   * `collection_payments.receipt_id`, el vínculo real entre un pago
--     y el comprobante que lo originó (antes solo existía en `notes`).
--   * anulación de un pago suelto y de un comprobante aprobado, solo
--     admin y con motivo obligatorio.
--   * `collection_money_corrections`, la bitácora con el snapshot de
--     lo anulado, para que el rastro sobreviva al borrado.
--
-- El pago se borra para que los triggers existentes recalculen cuota,
-- crédito y PTP; la bitácora conserva el detalle. Idempotente.
-- ============================================================

-- ============================================================
-- 1. Vínculo pago → comprobante
-- ============================================================
ALTER TABLE public.collection_payments
  ADD COLUMN IF NOT EXISTS receipt_id UUID;

-- Repara los pagos históricos: al aprobar un comprobante el 135
-- guardaba el id solo dentro de `notes`.
UPDATE public.collection_payments p
   SET receipt_id = r.id
  FROM public.collection_receipts r
 WHERE p.receipt_id IS NULL
   AND p.source = 'link'
   AND p.account_id = r.account_id
   AND p.notes = 'Comprobante ' || r.id::text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'collection_payments_receipt_fk'
  ) THEN
    -- NO ACTION: borrar un comprobante con pagos aplicados falla con
    -- un error claro en vez de dejar dinero huérfano. El borrado de
    -- la cuenta sigue funcionando porque ambas filas caen en cascada.
    ALTER TABLE public.collection_payments
      ADD CONSTRAINT collection_payments_receipt_fk
      FOREIGN KEY (receipt_id)
      REFERENCES public.collection_receipts(id);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_collection_payments_receipt
  ON public.collection_payments(receipt_id)
  WHERE receipt_id IS NOT NULL;

-- ============================================================
-- 2. Estado y rastro de anulación en el comprobante
-- ============================================================
ALTER TABLE public.collection_receipts
  ADD COLUMN IF NOT EXISTS void_reason TEXT,
  ADD COLUMN IF NOT EXISTS voided_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS voided_at TIMESTAMPTZ;

-- El CHECK original se creó inline (nombre autogenerado). Se busca
-- por su definición para no depender del nombre.
DO $$
DECLARE
  v_name TEXT;
BEGIN
  FOR v_name IN
    SELECT conname
      FROM pg_constraint
     WHERE conrelid = 'public.collection_receipts'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%pending%'
       AND pg_get_constraintdef(oid) LIKE '%approved%'
  LOOP
    EXECUTE format(
      'ALTER TABLE public.collection_receipts DROP CONSTRAINT %I',
      v_name
    );
  END LOOP;

  ALTER TABLE public.collection_receipts
    ADD CONSTRAINT collection_receipts_status_check
    CHECK (status IN ('pending', 'approved', 'rejected', 'voided'));
END $$;

-- Un comprobante en bolívares se convirtió con la tasa del día. Si se
-- edita el monto en USD o la fecha, el monto deja de cuadrar con su
-- tasa. La API ya lo bloquea; este trigger lo impide también en la
-- base. Se lee la moneda con `to_jsonb` para tolerar una base sin 141.
CREATE OR REPLACE FUNCTION public.collection_receipt_guard_ves()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF (to_jsonb(OLD)->>'currency') = 'VES'
     AND NEW.status = OLD.status
     AND (
       NEW.amount IS DISTINCT FROM OLD.amount
       OR NEW.paid_at IS DISTINCT FROM OLD.paid_at
     ) THEN
    RAISE EXCEPTION 'Un comprobante en bolívares se convirtió con la tasa registrada. Recházalo y pide un reenvío si el monto o la fecha están mal.'
      USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS collection_receipt_guard_ves
  ON public.collection_receipts;
CREATE TRIGGER collection_receipt_guard_ves
  BEFORE UPDATE ON public.collection_receipts
  FOR EACH ROW EXECUTE FUNCTION public.collection_receipt_guard_ves();

-- ============================================================
-- 3. Bitácora de correcciones de dinero
--
-- `payment_id` y `receipt_id` no llevan FK: el pago se borra y el
-- comprobante puede borrarse; el snapshot conserva la información.
-- ============================================================
CREATE TABLE IF NOT EXISTS public.collection_money_corrections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  debtor_id UUID REFERENCES public.collection_debtors(id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK (kind IN ('payment', 'receipt')),
  payment_id UUID,
  receipt_id UUID,
  amount_usd NUMERIC(14, 2) NOT NULL,
  currency TEXT CHECK (currency IS NULL OR currency IN ('USD', 'VES')),
  amount_original NUMERIC(14, 2),
  exchange_rate NUMERIC(18, 6),
  reason TEXT NOT NULL CHECK (length(btrim(reason)) >= 5),
  snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  voided_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_collection_money_corrections_account
  ON public.collection_money_corrections(account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_collection_money_corrections_receipt
  ON public.collection_money_corrections(receipt_id)
  WHERE receipt_id IS NOT NULL;

ALTER TABLE public.collection_money_corrections ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS collection_money_corrections_select
  ON public.collection_money_corrections;
CREATE POLICY collection_money_corrections_select
  ON public.collection_money_corrections
  FOR SELECT USING (public.is_account_member(account_id, 'admin'));

-- Sin políticas de INSERT/UPDATE/DELETE: solo escriben las funciones
-- SECURITY DEFINER de este archivo. La bitácora no se edita.

-- ============================================================
-- 4. Revisión del comprobante (135) con el vínculo real
--
-- Igual que la versión anterior; cada pago que se aplica guarda el
-- `receipt_id` para poder anular el comprobante completo después.
-- ============================================================
CREATE OR REPLACE FUNCTION public.collection_receipt_review(
  p_receipt_id UUID,
  p_decision TEXT,
  p_installment_id UUID DEFAULT NULL,
  p_notes TEXT DEFAULT NULL
)
RETURNS public.collection_receipts
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_receipt public.collection_receipts;
  v_remaining NUMERIC;
  v_alloc NUMERIC;
  v_balance NUMERIC;
  v_first UUID;
  v_row RECORD;
BEGIN
  SELECT r.* INTO v_receipt
    FROM public.collection_receipts r
   WHERE r.id = p_receipt_id
   FOR UPDATE;

  IF v_receipt.id IS NULL THEN
    RAISE EXCEPTION 'El comprobante no existe.' USING ERRCODE = 'P0002';
  END IF;

  IF NOT (
    public.is_account_member(v_receipt.account_id, 'admin')
    OR auth.role() = 'service_role'
  ) THEN
    RAISE EXCEPTION 'Solo un administrador puede revisar comprobantes.'
      USING ERRCODE = '42501';
  END IF;

  IF p_decision NOT IN ('approve', 'reject') THEN
    RAISE EXCEPTION 'Decisión inválida: %', p_decision USING ERRCODE = '22023';
  END IF;

  -- Idempotencia: repetir la misma decisión devuelve el estado actual.
  IF v_receipt.status = 'approved' AND p_decision = 'approve' THEN
    RETURN v_receipt;
  END IF;
  IF v_receipt.status = 'rejected' AND p_decision = 'reject' THEN
    RETURN v_receipt;
  END IF;
  IF v_receipt.status <> 'pending' THEN
    RAISE EXCEPTION 'El comprobante ya fue revisado.' USING ERRCODE = '22023';
  END IF;

  IF p_decision = 'reject' THEN
    UPDATE public.collection_receipts
       SET status = 'rejected',
           review_notes = NULLIF(btrim(COALESCE(p_notes, '')), ''),
           reviewed_by = auth.uid(),
           reviewed_at = NOW(),
           updated_at = NOW()
     WHERE id = p_receipt_id
     RETURNING * INTO v_receipt;
    RETURN v_receipt;
  END IF;

  v_remaining := v_receipt.amount;

  IF p_installment_id IS NOT NULL THEN
    SELECT i.id, (i.total - i.paid_amount) AS balance
      INTO v_row
      FROM public.collection_installments i
     WHERE i.id = p_installment_id
       AND i.account_id = v_receipt.account_id
       AND i.debtor_id = v_receipt.debtor_id
       AND i.status IN ('pending', 'partial')
     FOR UPDATE;

    IF v_row.id IS NULL THEN
      RAISE EXCEPTION 'La cuota no pertenece al deudor o ya está pagada.'
        USING ERRCODE = '22023';
    END IF;
    IF v_receipt.amount > v_row.balance + 0.005 THEN
      RAISE EXCEPTION 'El comprobante (%) excede el saldo de la cuota (%).',
        v_receipt.amount, v_row.balance USING ERRCODE = '22023';
    END IF;

    INSERT INTO public.collection_payments (
      account_id, installment_id, credit_id, debtor_id, amount, paid_at,
      method, reference, source, notes, created_by, receipt_id
    )
    SELECT
      i.account_id, i.id, i.credit_id, i.debtor_id, v_receipt.amount,
      v_receipt.paid_at, 'transfer', v_receipt.reference, 'link',
      'Comprobante ' || v_receipt.id, auth.uid(), v_receipt.id
    FROM public.collection_installments i
    WHERE i.id = p_installment_id;

    v_first := p_installment_id;
    v_remaining := 0;
  ELSE
    FOR v_row IN
      SELECT i.id, (i.total - i.paid_amount) AS balance
        FROM public.collection_installments i
       WHERE i.account_id = v_receipt.account_id
         AND i.debtor_id = v_receipt.debtor_id
         AND i.status IN ('pending', 'partial')
         AND i.total > i.paid_amount
       ORDER BY i.due_date ASC, i.number ASC
       FOR UPDATE
    LOOP
      EXIT WHEN v_remaining <= 0.005;

      v_balance := v_row.balance;
      v_alloc := LEAST(v_remaining, v_balance);
      CONTINUE WHEN v_alloc <= 0.005;

      INSERT INTO public.collection_payments (
        account_id, installment_id, credit_id, debtor_id, amount, paid_at,
        method, reference, source, notes, created_by, receipt_id
      )
      SELECT
        i.account_id, i.id, i.credit_id, i.debtor_id, v_alloc,
        v_receipt.paid_at, 'transfer', v_receipt.reference, 'link',
        'Comprobante ' || v_receipt.id, auth.uid(), v_receipt.id
      FROM public.collection_installments i
      WHERE i.id = v_row.id;

      v_first := COALESCE(v_first, v_row.id);
      v_remaining := v_remaining - v_alloc;
    END LOOP;
  END IF;

  IF v_remaining > 0.005 THEN
    RAISE EXCEPTION 'El comprobante excede el saldo pendiente del deudor (% sin aplicar).',
      v_remaining USING ERRCODE = '22023';
  END IF;

  UPDATE public.collection_receipts
     SET status = 'approved',
         installment_id = v_first,
         review_notes = NULLIF(btrim(COALESCE(p_notes, '')), ''),
         reviewed_by = auth.uid(),
         reviewed_at = NOW(),
         updated_at = NOW()
   WHERE id = p_receipt_id
   RETURNING * INTO v_receipt;

  -- Si el deudor quedó sin saldo, sus enlaces activos dejan de servir.
  IF NOT EXISTS (
    SELECT 1 FROM public.collection_installments i
     WHERE i.debtor_id = v_receipt.debtor_id
       AND i.status IN ('pending', 'partial')
       AND i.total > i.paid_amount
  ) THEN
    UPDATE public.collection_payment_links
       SET status = 'used', used_at = NOW()
     WHERE debtor_id = v_receipt.debtor_id
       AND status = 'active';
  END IF;

  RETURN v_receipt;
END;
$$;

-- ============================================================
-- 5. Anular un pago suelto
--
-- Solo pagos que no vienen de un comprobante. Si viniera de uno, la
-- anulación debe ser del comprobante completo para que el monto y su
-- tasa sigan cuadrando.
-- ============================================================
CREATE OR REPLACE FUNCTION public.collection_payment_void(
  p_payment_id UUID,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_payment public.collection_payments;
  v_reason TEXT;
BEGIN
  SELECT p.* INTO v_payment
    FROM public.collection_payments p
   WHERE p.id = p_payment_id
   FOR UPDATE;

  IF v_payment.id IS NULL THEN
    RAISE EXCEPTION 'El pago no existe.' USING ERRCODE = 'P0002';
  END IF;

  IF NOT (
    public.is_account_member(v_payment.account_id, 'admin')
    OR auth.role() = 'service_role'
  ) THEN
    RAISE EXCEPTION 'Solo un administrador puede anular un pago.'
      USING ERRCODE = '42501';
  END IF;

  v_reason := btrim(COALESCE(p_reason, ''));
  IF length(v_reason) < 5 THEN
    RAISE EXCEPTION 'Escribe el motivo de la anulación (mínimo 5 caracteres).'
      USING ERRCODE = '22023';
  END IF;
  v_reason := left(v_reason, 300);

  IF v_payment.receipt_id IS NOT NULL THEN
    RAISE EXCEPTION 'Este pago se aplicó desde un comprobante. Anula el comprobante completo para no descuadrar la cartera.'
      USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.collection_money_corrections (
    account_id, debtor_id, kind, payment_id, amount_usd, reason,
    snapshot, voided_by
  )
  VALUES (
    v_payment.account_id, v_payment.debtor_id, 'payment', v_payment.id,
    v_payment.amount, v_reason, to_jsonb(v_payment), auth.uid()
  );

  DELETE FROM public.collection_payments WHERE id = v_payment.id;

  RETURN jsonb_build_object(
    'ok', TRUE,
    'payment_id', v_payment.id,
    'amount_usd', v_payment.amount
  );
END;
$$;

-- ============================================================
-- 6. Anular un comprobante aprobado
--
-- Borra los pagos que aplicó, devuelve el comprobante a 'voided' y
-- reactiva el enlace del deudor si sigue vigente y volvió a deber.
-- El comprobante no se borra: queda como rastro con su motivo.
-- ============================================================
CREATE OR REPLACE FUNCTION public.collection_receipt_void(
  p_receipt_id UUID,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_receipt public.collection_receipts;
  v_reason TEXT;
  v_total NUMERIC;
  v_count INTEGER;
  v_payments JSONB;
BEGIN
  SELECT r.* INTO v_receipt
    FROM public.collection_receipts r
   WHERE r.id = p_receipt_id
   FOR UPDATE;

  IF v_receipt.id IS NULL THEN
    RAISE EXCEPTION 'El comprobante no existe.' USING ERRCODE = 'P0002';
  END IF;

  IF NOT (
    public.is_account_member(v_receipt.account_id, 'admin')
    OR auth.role() = 'service_role'
  ) THEN
    RAISE EXCEPTION 'Solo un administrador puede anular un comprobante.'
      USING ERRCODE = '42501';
  END IF;

  IF v_receipt.status = 'voided' THEN
    RETURN jsonb_build_object(
      'ok', TRUE,
      'already_voided', TRUE,
      'receipt_id', v_receipt.id
    );
  END IF;

  IF v_receipt.status <> 'approved' THEN
    RAISE EXCEPTION 'Solo se anula un comprobante aprobado. Uno pendiente se rechaza.'
      USING ERRCODE = '22023';
  END IF;

  v_reason := btrim(COALESCE(p_reason, ''));
  IF length(v_reason) < 5 THEN
    RAISE EXCEPTION 'Escribe el motivo de la anulación (mínimo 5 caracteres).'
      USING ERRCODE = '22023';
  END IF;
  v_reason := left(v_reason, 300);

  SELECT
    COALESCE(SUM(p.amount), 0),
    COUNT(*)::INTEGER,
    COALESCE(jsonb_agg(to_jsonb(p)), '[]'::jsonb)
  INTO v_total, v_count, v_payments
  FROM public.collection_payments p
  WHERE p.account_id = v_receipt.account_id
    AND (
      p.receipt_id = v_receipt.id
      OR (
        p.source = 'link'
        AND p.notes = 'Comprobante ' || v_receipt.id::text
      )
    );

  INSERT INTO public.collection_money_corrections (
    account_id, debtor_id, kind, receipt_id, amount_usd, currency,
    amount_original, exchange_rate, reason, snapshot, voided_by
  )
  VALUES (
    v_receipt.account_id, v_receipt.debtor_id, 'receipt', v_receipt.id,
    v_total,
    NULLIF(to_jsonb(v_receipt)->>'currency', ''),
    NULLIF(to_jsonb(v_receipt)->>'amount_original', '')::NUMERIC,
    NULLIF(to_jsonb(v_receipt)->>'exchange_rate', '')::NUMERIC,
    v_reason,
    jsonb_build_object('receipt', to_jsonb(v_receipt), 'payments', v_payments),
    auth.uid()
  );

  DELETE FROM public.collection_payments p
   WHERE p.account_id = v_receipt.account_id
     AND (
       p.receipt_id = v_receipt.id
       OR (
         p.source = 'link'
         AND p.notes = 'Comprobante ' || v_receipt.id::text
       )
     );

  UPDATE public.collection_receipts
     SET status = 'voided',
         void_reason = v_reason,
         voided_by = auth.uid(),
         voided_at = NOW(),
         updated_at = NOW()
   WHERE id = v_receipt.id
   RETURNING * INTO v_receipt;

  -- Si el banco ya estaba conciliado contra este comprobante, el
  -- movimiento vuelve a la bandeja para cruzarlo con el reenvío.
  -- Se usa SQL dinámico para no depender de que la 139 esté aplicada.
  IF to_regclass('public.collection_bank_movements') IS NOT NULL THEN
    EXECUTE $sql$
      UPDATE public.collection_bank_movements
         SET receipt_id = NULL,
             status = 'pending',
             matched_receipt_ids = '{}',
             updated_at = NOW()
       WHERE account_id = $1
         AND receipt_id = $2
    $sql$ USING v_receipt.account_id, v_receipt.id;
  END IF;

  -- Si el deudor volvió a deber, el enlace que se marcó 'used' sirve
  -- otra vez (si no venció y no hay ya otro activo).
  IF EXISTS (
    SELECT 1 FROM public.collection_installments i
     WHERE i.debtor_id = v_receipt.debtor_id
       AND i.status IN ('pending', 'partial')
       AND i.total > i.paid_amount
  ) THEN
    UPDATE public.collection_payment_links l
       SET status = 'active', used_at = NULL
     WHERE l.id = (
       SELECT l2.id
         FROM public.collection_payment_links l2
        WHERE l2.debtor_id = v_receipt.debtor_id
          AND l2.status = 'used'
          AND l2.expires_at > NOW()
          AND NOT EXISTS (
            SELECT 1
              FROM public.collection_payment_links a
             WHERE a.debtor_id = v_receipt.debtor_id
               AND a.status = 'active'
          )
        ORDER BY l2.created_at DESC
        LIMIT 1
     );
  END IF;

  RETURN jsonb_build_object(
    'ok', TRUE,
    'already_voided', FALSE,
    'receipt_id', v_receipt.id,
    'amount_usd', v_total,
    'payments_deleted', v_count
  );
END;
$$;

-- ============================================================
-- 7. Permisos
-- ============================================================
GRANT EXECUTE ON FUNCTION public.collection_receipt_review(
  UUID, TEXT, UUID, TEXT
) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.collection_payment_void(UUID, TEXT)
  TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.collection_receipt_void(UUID, TEXT)
  TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
