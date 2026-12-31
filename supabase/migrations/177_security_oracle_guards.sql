-- ============================================================
-- 177_security_oracle_guards.sql
--
-- Endurecimiento de RPCs de cobranza/ATC que revelaban si un UUID
-- existía en otro negocio (oráculo de existencia):
--   - atc_escalate_conversation
--   - collection_receipt_review
--   - collection_import_commit
--   - collection_payment_link_for_debtor
--   - collection_payment_import_commit
--
-- Ahora el permiso se comprueba en la misma consulta que busca la
-- fila y el error es idéntico para "no existe" y "no autorizado".
-- No cambia el flujo para usuarios legítimos de la cuenta.
--
-- Idempotente.
-- ============================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.atc_escalate_conversation(
  p_conversation_id UUID,
  p_to_queue_id UUID,
  p_form_data JSONB DEFAULT '{}'::jsonb,
  p_note TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_account_id UUID;
  v_status TEXT;
  v_queue RECORD;
  v_form_id UUID;
  v_fields JSONB;
  v_missing TEXT[];
  v_escalation_id UUID;
  v_actor UUID := auth.uid();
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'No tiene permiso para escalar esta conversación.'
      USING ERRCODE = '42501';
  END IF;

  SELECT account_id, status
    INTO v_account_id, v_status
    FROM public.conversations
   WHERE id = p_conversation_id;

  -- El mismo error si el hilo no existe que si es de otro negocio: el
  -- UUID no sirve como oráculo para descubrir conversaciones ajenas.
  IF v_account_id IS NULL
     OR NOT is_account_member(v_account_id, 'agent') THEN
    RAISE EXCEPTION 'No tiene permiso para escalar esta conversación.'
      USING ERRCODE = '42501';
  END IF;
  IF v_status = 'closed' THEN
    RAISE EXCEPTION 'Reabra la conversación antes de escalarla.';
  END IF;
  IF NOT is_account_member(v_account_id, 'agent') THEN
    RAISE EXCEPTION 'No tiene permiso para escalar esta conversación.';
  END IF;

  SELECT id, account_id, name, active
    INTO v_queue
    FROM public.atc_queues
   WHERE id = p_to_queue_id;

  IF v_queue.id IS NULL OR v_queue.account_id <> v_account_id THEN
    RAISE EXCEPTION 'La cola destino no pertenece a este negocio.';
  END IF;
  IF NOT v_queue.active THEN
    RAISE EXCEPTION 'La cola destino está inactiva.';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.atc_escalations
     WHERE conversation_id = p_conversation_id
       AND status = 'pending'
  ) THEN
    RAISE EXCEPTION 'Ya existe un escalamiento pendiente para esta conversación.';
  END IF;

  SELECT id, fields
    INTO v_form_id, v_fields
    FROM public.atc_escalation_forms
   WHERE queue_id = p_to_queue_id
     AND active
   ORDER BY created_at DESC
   LIMIT 1;

  v_missing := public.atc_validate_escalation_form(
    COALESCE(v_fields, '[]'::jsonb),
    p_form_data
  );

  IF coalesce(array_length(v_missing, 1), 0) > 0 THEN
    RAISE EXCEPTION 'Complete los campos obligatorios: %',
      array_to_string(v_missing, ', ');
  END IF;

  INSERT INTO public.atc_escalations (
    account_id, conversation_id, to_queue_id, form_id,
    form_data, note, created_by
  ) VALUES (
    v_account_id, p_conversation_id, p_to_queue_id, v_form_id,
    COALESCE(p_form_data, '{}'::jsonb), NULLIF(btrim(p_note), ''), v_actor
  )
  RETURNING id INTO v_escalation_id;

  UPDATE public.conversations
     SET status = 'escalated'
   WHERE id = p_conversation_id;

  INSERT INTO public.atc_conversation_events (
    account_id, conversation_id, event_type, actor_id, to_status, metadata
  ) VALUES (
    v_account_id, p_conversation_id, 'escalation_created', v_actor,
    'escalated',
    jsonb_build_object(
      'escalation_id', v_escalation_id,
      'queue_id', p_to_queue_id,
      'queue', v_queue.name
    )
  );

  RETURN v_escalation_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.collection_import_commit(p_batch_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_account UUID;
  v_portfolio UUID;
  v_status TEXT;
  v_row RECORD;
  v_doc TEXT;
  v_doc_type TEXT;
  v_name TEXT;
  v_phone TEXT;
  v_phone2 TEXT;
  v_email TEXT;
  v_address TEXT;
  v_city TEXT;
  v_folio TEXT;
  v_product TEXT;
  v_number INTEGER;
  v_due DATE;
  v_principal NUMERIC;
  v_interest NUMERIC;
  v_late NUMERIC;
  v_debtor UUID;
  v_credit UUID;
  v_installment UUID;
  v_created_debtors INTEGER := 0;
  v_created_credits INTEGER := 0;
  v_created_installments INTEGER := 0;
  v_updated_installments INTEGER := 0;
  v_errors INTEGER := 0;
BEGIN
  SELECT account_id, portfolio_id, status
    INTO v_account, v_portfolio, v_status
    FROM collection_import_batches
   WHERE id = p_batch_id;

  -- Mismo error si el lote no existe o es de otro negocio.
  IF v_account IS NULL
     OR NOT is_account_member(v_account, 'agent') THEN
    RAISE EXCEPTION 'Lote de importación no encontrado'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_status <> 'validated' THEN
    RAISE EXCEPTION 'El lote debe estar validado antes de confirmar (estado actual: %)', v_status;
  END IF;

  FOR v_row IN
    SELECT * FROM collection_import_rows
     WHERE batch_id = p_batch_id
       AND status IN ('valid', 'warning')
     ORDER BY row_number
  LOOP
    BEGIN
      v_doc := NULLIF(btrim(v_row.normalized->>'document_number'), '');
      v_doc_type := NULLIF(btrim(v_row.normalized->>'document_type'), '');
      v_name := NULLIF(btrim(v_row.normalized->>'name'), '');
      v_phone := NULLIF(btrim(v_row.normalized->>'phone_primary'), '');
      v_phone2 := NULLIF(btrim(v_row.normalized->>'phone_secondary'), '');
      v_email := NULLIF(btrim(v_row.normalized->>'email'), '');
      v_address := NULLIF(btrim(v_row.normalized->>'address'), '');
      v_city := NULLIF(btrim(v_row.normalized->>'city'), '');
      v_folio := NULLIF(btrim(v_row.normalized->>'folio'), '');
      v_product := NULLIF(btrim(v_row.normalized->>'product'), '');
      v_number := (v_row.normalized->>'installment_number')::INTEGER;
      v_due := (v_row.normalized->>'due_date')::DATE;
      v_principal := COALESCE((v_row.normalized->>'principal')::NUMERIC, 0);
      v_interest := COALESCE((v_row.normalized->>'interest')::NUMERIC, 0);
      v_late := COALESCE((v_row.normalized->>'late_fee')::NUMERIC, 0);

      IF v_name IS NULL THEN
        RAISE EXCEPTION 'Fila % sin nombre de deudor', v_row.row_number;
      END IF;
      IF v_folio IS NULL THEN
        RAISE EXCEPTION 'Fila % sin folio de crédito', v_row.row_number;
      END IF;
      IF v_number IS NULL OR v_number <= 0 THEN
        RAISE EXCEPTION 'Fila % con número de cuota inválido', v_row.row_number;
      END IF;
      IF v_due IS NULL THEN
        RAISE EXCEPTION 'Fila % sin fecha de vencimiento', v_row.row_number;
      END IF;

      -- Deudor: documento si existe; si no, nombre + teléfono.
      IF v_doc IS NOT NULL THEN
        SELECT id INTO v_debtor
          FROM collection_debtors
         WHERE account_id = v_account AND document_number = v_doc;
      ELSE
        SELECT id INTO v_debtor
          FROM collection_debtors
         WHERE account_id = v_account
           AND name = v_name
           AND phone_primary IS NOT DISTINCT FROM v_phone
         LIMIT 1;
      END IF;

      IF v_debtor IS NULL THEN
        INSERT INTO collection_debtors (
          account_id, portfolio_id, document_type, document_number, name,
          phone_primary, phone_secondary, email, address, city, country, created_by
        ) VALUES (
          v_account, v_portfolio, v_doc_type, v_doc, v_name,
          v_phone, v_phone2, v_email, v_address, v_city, 'VE', auth.uid()
        )
        RETURNING id INTO v_debtor;
        v_created_debtors := v_created_debtors + 1;
      ELSE
        UPDATE collection_debtors
           SET portfolio_id = COALESCE(v_portfolio, portfolio_id),
               name = COALESCE(v_name, name),
               phone_primary = COALESCE(v_phone, phone_primary),
               phone_secondary = COALESCE(v_phone2, phone_secondary),
               email = COALESCE(v_email, email),
               address = COALESCE(v_address, address),
               city = COALESCE(v_city, city),
               updated_at = NOW()
         WHERE id = v_debtor;
      END IF;

      -- Crédito por folio. Los totales se recalculan al final desde
      -- las cuotas; aquí solo se crea/actualiza la cabecera.
      SELECT id INTO v_credit
        FROM collection_credits
       WHERE account_id = v_account AND folio = v_folio;

      IF v_credit IS NULL THEN
        INSERT INTO collection_credits (
          account_id, debtor_id, portfolio_id, folio, product, created_at
        ) VALUES (
          v_account, v_debtor, v_portfolio, v_folio, v_product, NOW()
        )
        RETURNING id INTO v_credit;
        v_created_credits := v_created_credits + 1;
      ELSE
        UPDATE collection_credits
           SET debtor_id = v_debtor,
               portfolio_id = COALESCE(v_portfolio, portfolio_id),
               product = COALESCE(v_product, product),
               updated_at = NOW()
         WHERE id = v_credit;
      END IF;

      -- Cuota por (crédito, número).
      SELECT id INTO v_installment
        FROM collection_installments
       WHERE credit_id = v_credit AND number = v_number;

      IF v_installment IS NULL THEN
        INSERT INTO collection_installments (
          account_id, credit_id, debtor_id, number, due_date,
          principal, interest, late_fee
        ) VALUES (
          v_account, v_credit, v_debtor, v_number, v_due,
          v_principal, v_interest, v_late
        )
        RETURNING id INTO v_installment;
        v_created_installments := v_created_installments + 1;
      ELSE
        UPDATE collection_installments
           SET due_date = v_due,
               principal = CASE WHEN status = 'paid' THEN principal ELSE v_principal END,
               interest = CASE WHEN status = 'paid' THEN interest ELSE v_interest END,
               late_fee = CASE WHEN status = 'paid' THEN late_fee ELSE v_late END,
               updated_at = NOW()
         WHERE id = v_installment;
        v_updated_installments := v_updated_installments + 1;
      END IF;

      UPDATE collection_import_rows
         SET status = 'imported',
             debtor_id = v_debtor,
             credit_id = v_credit,
             installment_id = v_installment
       WHERE id = v_row.id;

    EXCEPTION WHEN OTHERS THEN
      v_errors := v_errors + 1;
      UPDATE collection_import_rows
         SET status = 'error',
             errors = to_jsonb(ARRAY[SQLERRM])
       WHERE id = v_row.id;
    END;
  END LOOP;

  -- Totales del crédito = suma de sus cuotas.
  UPDATE collection_credits c
     SET principal = x.principal,
         interest = x.interest,
         late_fee = x.late_fee,
         updated_at = NOW()
    FROM (
      SELECT i.credit_id,
             SUM(i.principal) AS principal,
             SUM(i.interest) AS interest,
             SUM(i.late_fee) AS late_fee
        FROM collection_installments i
       WHERE i.id IN (
         SELECT installment_id FROM collection_import_rows
          WHERE batch_id = p_batch_id AND installment_id IS NOT NULL
       )
       GROUP BY i.credit_id
    ) x
   WHERE c.id = x.credit_id;

  -- Segmento por la cuota vencida más antigua.
  UPDATE collection_debtors d
     SET segment = CASE
           WHEN x.days IS NULL OR x.days <= 15 THEN 'preventiva'
           WHEN x.days <= 30 THEN 'temprana'
           WHEN x.days <= 60 THEN 'media'
           WHEN x.days <= 90 THEN 'tardia'
           ELSE 'critica'
         END,
         updated_at = NOW()
    FROM (
      SELECT d2.id,
             MAX(CURRENT_DATE - i.due_date) FILTER (
               WHERE i.status IN ('pending', 'partial') AND i.due_date < CURRENT_DATE
             ) AS days
        FROM collection_debtors d2
        LEFT JOIN collection_installments i ON i.debtor_id = d2.id
       WHERE d2.id IN (
         SELECT DISTINCT debtor_id FROM collection_import_rows
          WHERE batch_id = p_batch_id AND debtor_id IS NOT NULL
       )
       GROUP BY d2.id
    ) x
   WHERE d.id = x.id;

  UPDATE collection_import_batches
     SET status = 'committed',
         committed_at = NOW(),
         summary = jsonb_build_object(
           'created_debtors', v_created_debtors,
           'created_credits', v_created_credits,
           'created_installments', v_created_installments,
           'updated_installments', v_updated_installments,
           'errors', v_errors,
           'committed_rows', (
             SELECT COUNT(*) FROM collection_import_rows
              WHERE batch_id = p_batch_id AND status = 'imported'
           )
         )
   WHERE id = p_batch_id;

  -- Recalcula prioridades si la migración 076 ya está aplicada.
  BEGIN
    PERFORM collection_recompute_priorities(v_account);
  EXCEPTION WHEN undefined_function THEN
    NULL;
  END;

  RETURN (SELECT summary FROM collection_import_batches WHERE id = p_batch_id);
END;
$$;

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
  IF auth.uid() IS NULL AND auth.role() <> 'service_role' THEN
    RAISE EXCEPTION 'Solo un administrador puede revisar comprobantes.'
      USING ERRCODE = '42501';
  END IF;

  SELECT r.* INTO v_receipt
    FROM public.collection_receipts r
   WHERE r.id = p_receipt_id
     AND (
       auth.role() = 'service_role'
       OR public.is_account_member(r.account_id, 'admin')
     )
   FOR UPDATE;

  -- Mismo error si no existe que si es de otro negocio o el rol no
  -- alcanza: el UUID no revela comprobantes ajenos.
  IF v_receipt.id IS NULL THEN
    RAISE EXCEPTION 'El comprobante no existe o no tiene permiso para revisarlo.'
      USING ERRCODE = 'P0002';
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

CREATE OR REPLACE FUNCTION public.collection_payment_link_for_debtor(
  p_debtor_id UUID,
  p_amount NUMERIC DEFAULT NULL,
  p_days INTEGER DEFAULT NULL
)
RETURNS TABLE (
  link_id UUID,
  token TEXT,
  amount NUMERIC,
  expires_at TIMESTAMPTZ,
  created BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_debtor public.collection_debtors;
  v_link public.collection_payment_links;
  v_days INTEGER;
  v_total NUMERIC;
BEGIN
  IF auth.uid() IS NULL AND auth.role() <> 'service_role' THEN
    RAISE EXCEPTION 'No perteneces a este negocio.' USING ERRCODE = '42501';
  END IF;

  SELECT d.* INTO v_debtor
    FROM public.collection_debtors d
   WHERE d.id = p_debtor_id
     AND (
       auth.role() = 'service_role'
       OR public.is_account_member(d.account_id, 'agent')
     );

  -- Mismo error si el deudor no existe que si es de otro negocio.
  IF v_debtor.id IS NULL THEN
    RAISE EXCEPTION 'El deudor no existe o no perteneces a este negocio.'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT l.* INTO v_link
    FROM public.collection_payment_links l
   WHERE l.debtor_id = p_debtor_id
     AND l.status = 'active'
     AND l.expires_at > NOW()
   ORDER BY l.created_at DESC
   LIMIT 1;

  IF v_link.id IS NOT NULL THEN
    RETURN QUERY
      SELECT v_link.id, v_link.token, v_link.amount, v_link.expires_at, FALSE;
    RETURN;
  END IF;

  UPDATE public.collection_payment_links
     SET status = 'expired'
   WHERE debtor_id = p_debtor_id
     AND status = 'active'
     AND expires_at <= NOW();

  SELECT COALESCE(ps.link_expiry_days, 7) INTO v_days
    FROM public.collection_payment_settings ps
   WHERE ps.account_id = v_debtor.account_id;
  v_days := LEAST(GREATEST(COALESCE(p_days, v_days, 7), 1), 90);

  SELECT COALESCE(SUM(i.total - i.paid_amount), 0) INTO v_total
    FROM public.collection_installments i
   WHERE i.debtor_id = p_debtor_id
     AND i.status IN ('pending', 'partial')
     AND i.total > i.paid_amount;

  INSERT INTO public.collection_payment_links (
    account_id, debtor_id, amount, expires_at, created_by
  )
  VALUES (
    v_debtor.account_id,
    p_debtor_id,
    COALESCE(p_amount, NULLIF(v_total, 0)),
    NOW() + make_interval(days => v_days),
    auth.uid()
  )
  RETURNING * INTO v_link;

  RETURN QUERY
    SELECT v_link.id, v_link.token, v_link.amount, v_link.expires_at, TRUE;
END;
$$;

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

  -- Mismo error si el lote no existe o es de otro negocio.
  IF v_account IS NULL
     OR NOT public.is_account_member(v_account, 'agent') THEN
    RAISE EXCEPTION 'Lote de pagos no encontrado.'
      USING ERRCODE = 'P0002';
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

-- Refuerzo explícito de permisos (CREATE OR REPLACE conserva los ACL,
-- pero dejamos el estado deseado por escrito).
REVOKE ALL ON FUNCTION public.atc_escalate_conversation(UUID, UUID, JSONB, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.atc_escalate_conversation(UUID, UUID, JSONB, TEXT) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.collection_import_commit(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.collection_import_commit(UUID) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.collection_receipt_review(UUID, TEXT, UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.collection_receipt_review(UUID, TEXT, UUID, TEXT) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.collection_payment_link_for_debtor(UUID, NUMERIC, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.collection_payment_link_for_debtor(UUID, NUMERIC, INTEGER) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.collection_payment_import_commit(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.collection_payment_import_commit(UUID) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
