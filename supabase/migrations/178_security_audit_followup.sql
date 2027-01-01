-- ============================================================
-- 178_security_audit_followup.sql
--
-- Segunda pasada de auditoría de seguridad (producción):
--
-- 1. Cierra el oráculo de existencia de UUIDs en 15 funciones
--    (mismo patrón que la 177): la comprobación de pertenencia va
--    dentro del SELECT y "no existe" / "no autorizado" devuelven el
--    mismo error P0002. Incluye campañas, cobranza y merge_contacts.
-- 2. collection_seed_account_defaults exige pertenencia a la cuenta
--    (salvo service_role o llamada desde trigger).
-- 3. Endurece la policy de subida de contact-avatars para exigir
--    membresía de la cuenta.
-- 4. Revoca privilegios directos de anon sobre tablas/secuencias de
--    public y cierra los privilegios por defecto de tablas,
--    secuencias y funciones (también para el rol supabase_admin).
--
-- Idempotente: CREATE OR REPLACE, REVOKE/GRANT y DROP POLICY IF EXISTS.
-- ============================================================

BEGIN;


-- attach_campaign_call
CREATE OR REPLACE FUNCTION public.attach_campaign_call(
  p_contact_id UUID,
  p_call_id UUID
) RETURNS SETOF public.outbound_campaign_contacts
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_account UUID;
BEGIN
  SELECT camp.account_id
    INTO v_account
    FROM public.outbound_campaign_contacts c
    JOIN public.outbound_campaigns camp ON camp.id = c.campaign_id
   WHERE c.id = p_contact_id
     AND is_account_member(camp.account_id, 'agent');

  IF v_account IS NULL THEN
    RAISE EXCEPTION 'El contacto de campaña no existe o no tienes acceso.' USING ERRCODE = 'P0002';
  END IF;

  RETURN QUERY
  WITH updated AS (
    UPDATE public.outbound_campaign_contacts c
       SET call_session_id = p_call_id,
           last_call_id = p_call_id,
           last_attempt_at = NOW(),
           reserved_until = NULL
     WHERE c.id = p_contact_id
       AND c.status = 'dialing'
       AND (
         c.assigned_user_id = auth.uid()
         OR is_account_member(v_account, 'admin')
       )
       AND EXISTS (
         SELECT 1
           FROM public.call_sessions s
          WHERE s.id = p_call_id
            AND s.account_id = v_account
            AND s.direction = 'outbound'
            AND s.metadata->>'campaign_contact_id' = p_contact_id::text
       )
    RETURNING c.*
  )
  SELECT * FROM updated;
END;
$$;
REVOKE ALL ON FUNCTION public.attach_campaign_call(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.attach_campaign_call(uuid, uuid) TO authenticated, service_role;

-- claim_campaign_contact
CREATE OR REPLACE FUNCTION public.claim_campaign_contact(
  p_campaign_id UUID,
  p_reservation_seconds INT DEFAULT 120
) RETURNS SETOF public.outbound_campaign_contacts
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_account UUID;
  v_status TEXT;
  v_seconds INT;
BEGIN
  -- La reserva vive entre 30 s y 10 min; por defecto 2 min.
  v_seconds := GREATEST(30, LEAST(COALESCE(p_reservation_seconds, 120), 600));

  SELECT account_id, status
    INTO v_account, v_status
    FROM public.outbound_campaigns
   WHERE id = p_campaign_id
     AND is_account_member(account_id, 'agent');

  IF v_account IS NULL THEN
    RAISE EXCEPTION 'La campaña no existe o no tienes acceso.' USING ERRCODE = 'P0002';
  END IF;
  IF v_status <> 'active' THEN
    RAISE EXCEPTION 'La campaña no está activa.' USING ERRCODE = 'P0001';
  END IF;

  -- Reservas vencidas que nunca llegaron a marcar.
  UPDATE public.outbound_campaign_contacts
     SET status = 'pending',
         assigned_user_id = NULL,
         reserved_until = NULL
   WHERE campaign_id = p_campaign_id
     AND status = 'dialing'
     AND call_session_id IS NULL
     AND (reserved_until IS NULL OR reserved_until < NOW());

  -- Marcaciones que terminaron sin que el contacto se cerrara (se
  -- cayó el navegador o el webhook no llegó). Cuenta el intento para
  -- no reintentar para siempre.
  UPDATE public.outbound_campaign_contacts c
     SET attempts = c.attempts + 1,
         last_outcome = COALESCE(c.last_outcome, 'unknown'),
         last_attempt_at = COALESCE(c.last_attempt_at, NOW()),
         status = CASE
           WHEN c.attempts + 1 >= camp.max_attempts THEN 'exhausted'
           ELSE 'pending'
         END,
         assigned_user_id = NULL,
         reserved_until = NULL
    FROM public.outbound_campaigns camp
   WHERE camp.id = c.campaign_id
     AND c.campaign_id = p_campaign_id
     AND c.status = 'dialing'
     AND c.call_session_id IS NOT NULL
     AND EXISTS (
       SELECT 1
         FROM public.call_sessions s
        WHERE s.id = c.call_session_id
          AND s.status IN ('ended', 'missed', 'failed', 'cancelled')
     );

  -- Pendientes que ya no pueden intentarse (el admin bajó el tope de
  -- intentos o venían agotados): pasan a `exhausted` antes de contar
  -- si queda trabajo.
  UPDATE public.outbound_campaign_contacts c
     SET status = 'exhausted'
    FROM public.outbound_campaigns camp
   WHERE camp.id = c.campaign_id
     AND c.campaign_id = p_campaign_id
     AND c.status = 'pending'
     AND c.attempts >= camp.max_attempts;

  -- Si ya no queda trabajo, se cierra sola.
  IF NOT EXISTS (
    SELECT 1
      FROM public.outbound_campaign_contacts
     WHERE campaign_id = p_campaign_id
       AND status IN ('pending', 'dialing')
  ) THEN
    UPDATE public.outbound_campaigns
       SET status = 'completed',
           completed_at = COALESCE(completed_at, NOW())
     WHERE id = p_campaign_id
       AND status = 'active';
    RETURN;
  END IF;

  RETURN QUERY
  WITH picked AS (
    SELECT c.id
      FROM public.outbound_campaign_contacts c
      JOIN public.outbound_campaigns camp ON camp.id = c.campaign_id
     WHERE c.campaign_id = p_campaign_id
       AND c.status = 'pending'
       AND c.attempts < camp.max_attempts
     ORDER BY c.created_at ASC, c.id ASC
     FOR UPDATE OF c SKIP LOCKED
     LIMIT 1
  ), updated AS (
    UPDATE public.outbound_campaign_contacts c
       SET status = 'dialing',
           assigned_user_id = auth.uid(),
           reserved_until = NOW() + make_interval(secs => v_seconds)
      FROM picked
     WHERE c.id = picked.id
    RETURNING c.*
  )
  SELECT * FROM updated;
END;
$$;
REVOKE ALL ON FUNCTION public.claim_campaign_contact(uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_campaign_contact(uuid, integer) TO authenticated, service_role;

-- collection_assign_debtor
CREATE OR REPLACE FUNCTION public.collection_assign_debtor(
  p_debtor_id UUID,
  p_user_id UUID
)
RETURNS TABLE (
  debtor_id UUID,
  assigned_to UUID,
  agent_user_id UUID,
  agent_name TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_account UUID;
  v_profile UUID;
  v_role account_role_enum;
  v_name TEXT;
BEGIN
  SELECT d.account_id
    INTO v_account
    FROM public.collection_debtors d
   WHERE d.id = p_debtor_id
     AND is_account_member(d.account_id, 'supervisor')
   FOR UPDATE;

  IF v_account IS NULL THEN
    RAISE EXCEPTION 'El deudor no existe o no tienes acceso.' USING ERRCODE = 'P0002';
  END IF;

  SELECT
    m.role,
    p.id,
    COALESCE(
      NULLIF(btrim(m.display_name), ''),
      NULLIF(btrim(p.full_name), ''),
      p.email,
      'Sin nombre'
    )
  INTO v_role, v_profile, v_name
  FROM public.account_members m
  JOIN public.profiles p ON p.user_id = m.user_id
  WHERE m.account_id = v_account
    AND m.user_id = p_user_id;

  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'El usuario no pertenece a este negocio.' USING ERRCODE = 'P0001';
  END IF;
  IF v_role = 'viewer' THEN
    RAISE EXCEPTION 'No se puede asignar cartera a un usuario de solo lectura.'
      USING ERRCODE = 'P0001';
  END IF;

  -- Alias explícito: `debtor_id` también es una variable de salida.
  UPDATE public.collection_assignments ca
     SET status = 'reassigned'
   WHERE ca.debtor_id = p_debtor_id
     AND ca.status = 'active'
     AND ca.user_id <> v_profile;

  INSERT INTO public.collection_assignments (
    account_id, debtor_id, user_id, queue, priority_score, reason
  )
  SELECT
    v_account, d.id, v_profile, 'general', d.priority_score,
    'Reasignado desde supervisión'
  FROM public.collection_debtors d
  WHERE d.id = p_debtor_id
  ON CONFLICT DO NOTHING;

  UPDATE public.collection_debtors
     SET assigned_to = v_profile,
         updated_at = NOW()
   WHERE id = p_debtor_id;

  RETURN QUERY
  SELECT d.id, d.assigned_to, p.user_id, v_name
  FROM public.collection_debtors d
  JOIN public.profiles p ON p.id = d.assigned_to
  WHERE d.id = p_debtor_id;
END;
$$;
REVOKE ALL ON FUNCTION public.collection_assign_debtor(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.collection_assign_debtor(uuid, uuid) TO authenticated, service_role;

-- collection_claim_debtor
CREATE OR REPLACE FUNCTION public.collection_claim_debtor(
  p_debtor_id UUID
)
RETURNS TABLE (
  debtor_id UUID,
  assigned_to UUID,
  agent_user_id UUID,
  agent_name TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_account UUID;
  v_assigned UUID;
  v_me UUID;
  v_other_name TEXT;
BEGIN
  SELECT d.account_id, d.assigned_to
    INTO v_account, v_assigned
    FROM public.collection_debtors d
   WHERE d.id = p_debtor_id
     AND is_account_member(d.account_id, 'agent')
   FOR UPDATE;

  IF v_account IS NULL THEN
    RAISE EXCEPTION 'El deudor no existe o no tienes acceso.' USING ERRCODE = 'P0002';
  END IF;

  SELECT p.id INTO v_me
    FROM public.profiles p
   WHERE p.user_id = auth.uid();

  IF v_me IS NULL THEN
    RAISE EXCEPTION 'Tu perfil no está configurado.' USING ERRCODE = 'P0001';
  END IF;

  IF v_assigned IS NOT NULL
     AND v_assigned <> v_me
     AND NOT is_account_member(v_account, 'admin') THEN
    SELECT COALESCE(
             NULLIF(btrim(am.display_name), ''),
             NULLIF(btrim(p.full_name), ''),
             p.email,
             'Otro gestor'
           )
      INTO v_other_name
      FROM public.profiles p
      LEFT JOIN public.account_members am
        ON am.user_id = p.user_id AND am.account_id = v_account
     WHERE p.id = v_assigned;

    RAISE EXCEPTION 'Este deudor ya lo tomó %.', COALESCE(v_other_name, 'otro gestor')
      USING ERRCODE = 'P0001';
  END IF;

  -- Si un admin lo toma, la asignación anterior se cierra.
  -- Alias explícito: `debtor_id` también es una variable de salida.
  UPDATE public.collection_assignments ca
     SET status = 'reassigned'
   WHERE ca.debtor_id = p_debtor_id
     AND ca.status = 'active'
     AND ca.user_id <> v_me;

  INSERT INTO public.collection_assignments (
    account_id, debtor_id, user_id, queue, priority_score, reason
  )
  SELECT v_account, d.id, v_me, 'general', d.priority_score,
         'Tomado desde la consola de cobranza'
    FROM public.collection_debtors d
   WHERE d.id = p_debtor_id
  ON CONFLICT DO NOTHING;

  UPDATE public.collection_debtors
     SET assigned_to = v_me,
         updated_at = NOW()
   WHERE id = p_debtor_id;

  RETURN QUERY
  SELECT d.id,
         d.assigned_to,
         p.user_id,
         COALESCE(
           NULLIF(btrim(am.display_name), ''),
           NULLIF(btrim(p.full_name), ''),
           p.email
         )::TEXT
    FROM public.collection_debtors d
    JOIN public.profiles p ON p.id = d.assigned_to
    LEFT JOIN public.account_members am
      ON am.user_id = p.user_id AND am.account_id = v_account
   WHERE d.id = p_debtor_id;
END;
$$;
REVOKE ALL ON FUNCTION public.collection_claim_debtor(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.collection_claim_debtor(uuid) TO authenticated, service_role;

-- collection_payment_void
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
     AND (
       public.is_account_member(p.account_id, 'admin')
       OR auth.role() = 'service_role'
     )
   FOR UPDATE;

  IF v_payment.id IS NULL THEN
    RAISE EXCEPTION 'El pago no existe o no tienes acceso.' USING ERRCODE = 'P0002';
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
REVOKE ALL ON FUNCTION public.collection_payment_void(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.collection_payment_void(uuid, text) TO authenticated, service_role;

-- collection_receipt_update
CREATE OR REPLACE FUNCTION public.collection_receipt_update(
  p_receipt_id UUID,
  p_amount NUMERIC DEFAULT NULL,
  p_paid_at DATE DEFAULT NULL,
  p_reference TEXT DEFAULT NULL,
  p_bank TEXT DEFAULT NULL,
  p_notes TEXT DEFAULT NULL
)
RETURNS public.collection_receipts
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_receipt public.collection_receipts;
  v_amount NUMERIC;
  v_paid_at DATE;
  v_reference TEXT;
BEGIN
  SELECT r.* INTO v_receipt
    FROM public.collection_receipts r
   WHERE r.id = p_receipt_id
     AND (
       public.is_account_member(r.account_id, 'admin')
       OR auth.role() = 'service_role'
     )
   FOR UPDATE;

  IF v_receipt.id IS NULL THEN
    RAISE EXCEPTION 'El comprobante no existe o no tienes acceso.' USING ERRCODE = 'P0002';
  END IF;

  IF v_receipt.status <> 'pending' THEN
    RAISE EXCEPTION 'Solo se corrigen comprobantes pendientes.'
      USING ERRCODE = '22023';
  END IF;

  v_amount := COALESCE(p_amount, v_receipt.amount);
  IF v_amount IS NULL OR v_amount <= 0 THEN
    RAISE EXCEPTION 'El monto debe ser mayor que cero.' USING ERRCODE = '22023';
  END IF;

  v_paid_at := COALESCE(p_paid_at, v_receipt.paid_at);
  IF v_paid_at < CURRENT_DATE - 90 OR v_paid_at > CURRENT_DATE + 1 THEN
    RAISE EXCEPTION 'La fecha del pago está fuera del rango permitido (últimos 90 días).'
      USING ERRCODE = '22023';
  END IF;

  v_reference := COALESCE(
    NULLIF(btrim(COALESCE(p_reference, '')), ''),
    v_receipt.reference
  );
  IF v_reference IS NOT NULL AND length(v_reference) > 80 THEN
    RAISE EXCEPTION 'La referencia no puede pasar de 80 caracteres.'
      USING ERRCODE = '22023';
  END IF;

  BEGIN
    UPDATE public.collection_receipts
       SET amount = v_amount,
           paid_at = v_paid_at,
           reference = v_reference,
           bank = COALESCE(NULLIF(btrim(COALESCE(p_bank, '')), ''), bank),
           notes = COALESCE(NULLIF(btrim(COALESCE(p_notes, '')), ''), notes),
           updated_at = NOW()
     WHERE id = p_receipt_id
     RETURNING * INTO v_receipt;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'Ya existe un comprobante con esa referencia y monto.'
      USING ERRCODE = '23505';
  END;

  RETURN v_receipt;
END;
$$;
REVOKE ALL ON FUNCTION public.collection_receipt_update(uuid, numeric, date, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.collection_receipt_update(uuid, numeric, date, text, text, text) TO authenticated, service_role;

-- collection_receipt_void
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
     AND (
       public.is_account_member(r.account_id, 'admin')
       OR auth.role() = 'service_role'
     )
   FOR UPDATE;

  IF v_receipt.id IS NULL THEN
    RAISE EXCEPTION 'El comprobante no existe o no tienes acceso.' USING ERRCODE = 'P0002';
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
REVOKE ALL ON FUNCTION public.collection_receipt_void(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.collection_receipt_void(uuid, text) TO authenticated, service_role;

-- collection_record_action
CREATE OR REPLACE FUNCTION public.collection_record_action(
  p_debtor_id UUID,
  p_level1 TEXT,
  p_level2 TEXT DEFAULT NULL,
  p_channel TEXT DEFAULT 'call',
  p_direction TEXT DEFAULT 'outbound',
  p_notes TEXT DEFAULT NULL,
  p_credit_id UUID DEFAULT NULL,
  p_installment_id UUID DEFAULT NULL,
  p_amount NUMERIC DEFAULT NULL,
  p_due_date DATE DEFAULT NULL,
  p_debtor_status TEXT DEFAULT NULL,
  p_call_session_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_account UUID;
  v_credit UUID;
  v_action UUID;
  v_promise UUID;
  v_channel TEXT;
  v_direction TEXT;
  v_status TEXT;
  v_allowed TEXT[];
  v_call public.call_sessions;
BEGIN
  SELECT d.account_id INTO v_account
    FROM public.collection_debtors d
   WHERE d.id = p_debtor_id
     AND is_account_member(d.account_id, 'agent');

  IF v_account IS NULL THEN
    RAISE EXCEPTION 'El deudor no existe o no tienes acceso.' USING ERRCODE = 'P0002';
  END IF;

  v_channel := lower(COALESCE(p_channel, 'call'));
  IF v_channel NOT IN ('call', 'whatsapp', 'sms', 'email', 'visit', 'other') THEN
    v_channel := 'other';
  END IF;

  v_direction := lower(COALESCE(p_direction, 'outbound'));
  IF v_direction NOT IN ('outbound', 'inbound') THEN
    v_direction := 'outbound';
  END IF;

  IF p_debtor_status IS NOT NULL AND btrim(p_debtor_status) <> '' THEN
    v_status := lower(btrim(p_debtor_status));
    IF is_account_member(v_account, 'admin') THEN
      v_allowed := ARRAY['contactado', 'negociacion', 'acuerdo', 'ilocalizable', 'juridico'];
    ELSE
      v_allowed := ARRAY['contactado', 'negociacion', 'acuerdo', 'ilocalizable'];
    END IF;
    IF NOT (v_status = ANY (v_allowed)) THEN
      RAISE EXCEPTION 'Estado de deudor no permitido: %', p_debtor_status
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF p_credit_id IS NOT NULL THEN
    SELECT c.id INTO v_credit
      FROM public.collection_credits c
     WHERE c.id = p_credit_id
       AND c.debtor_id = p_debtor_id;
    IF v_credit IS NULL THEN
      RAISE EXCEPTION 'El crédito no pertenece a este deudor.' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF p_installment_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.collection_installments i
       WHERE i.id = p_installment_id
         AND i.debtor_id = p_debtor_id
    ) THEN
      RAISE EXCEPTION 'La cuota no pertenece a este deudor.' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  -- Vincular una llamada exige que sea del negocio y del propio agente
  -- (un admin puede auditar y vincular cualquiera).
  IF p_call_session_id IS NOT NULL THEN
    SELECT * INTO v_call
      FROM public.call_sessions s
     WHERE s.id = p_call_session_id
       AND s.account_id = v_account;

    IF v_call.id IS NULL THEN
      RAISE EXCEPTION 'La llamada no pertenece a este negocio.' USING ERRCODE = 'P0001';
    END IF;
    IF v_call.agent_user_id IS DISTINCT FROM auth.uid()
       AND NOT is_account_member(v_account, 'admin') THEN
      RAISE EXCEPTION 'Solo puedes vincular tus propias llamadas.' USING ERRCODE = '42501';
    END IF;
  END IF;

  INSERT INTO public.collection_actions (
    account_id, debtor_id, credit_id, installment_id, user_id,
    channel, direction, level1_code, level2_code, notes,
    call_duration_seconds, started_at, ended_at, call_session_id
  ) VALUES (
    v_account, p_debtor_id, v_credit, p_installment_id, auth.uid(),
    v_channel, v_direction, p_level1, NULLIF(btrim(p_level2), ''),
    left(p_notes, 2000),
    v_call.duration_seconds, v_call.started_at, v_call.ended_at,
    p_call_session_id
  ) RETURNING id INTO v_action;

  IF NULLIF(btrim(p_level2), '') = 'ptp' THEN
    IF v_credit IS NULL THEN
      RAISE EXCEPTION 'La promesa de pago necesita un crédito.' USING ERRCODE = 'P0001';
    END IF;
    IF p_amount IS NULL OR p_amount <= 0 THEN
      RAISE EXCEPTION 'El monto de la promesa debe ser mayor que cero.' USING ERRCODE = 'P0001';
    END IF;
    IF p_due_date IS NULL THEN
      RAISE EXCEPTION 'La promesa de pago necesita una fecha.' USING ERRCODE = 'P0001';
    END IF;
    IF p_due_date < CURRENT_DATE THEN
      RAISE EXCEPTION 'La fecha de la promesa no puede estar en el pasado.' USING ERRCODE = 'P0001';
    END IF;

    INSERT INTO public.collection_promises (
      account_id, debtor_id, credit_id, action_id, amount, due_date,
      channel, notes, created_by
    ) VALUES (
      v_account, p_debtor_id, v_credit, v_action, p_amount, p_due_date,
      v_channel, left(p_notes, 2000), auth.uid()
    ) RETURNING id INTO v_promise;

    UPDATE public.collection_actions
       SET promise_id = v_promise
     WHERE id = v_action;
  END IF;

  IF v_status IS NOT NULL THEN
    UPDATE public.collection_debtors
       SET status = v_status,
           updated_at = NOW()
     WHERE id = p_debtor_id;
  END IF;

  RETURN jsonb_build_object(
    'action_id', v_action,
    'promise_id', v_promise,
    'debtor_status', v_status
  );
END;
$$;
REVOKE ALL ON FUNCTION public.collection_record_action(uuid, text, text, text, text, text, uuid, uuid, numeric, date, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.collection_record_action(uuid, text, text, text, text, text, uuid, uuid, numeric, date, text, uuid) TO authenticated, service_role;

-- collection_release_debtor
CREATE OR REPLACE FUNCTION public.collection_release_debtor(
  p_debtor_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_account UUID;
  v_assigned UUID;
  v_me UUID;
  v_count INT;
BEGIN
  SELECT d.account_id, d.assigned_to
    INTO v_account, v_assigned
    FROM public.collection_debtors d
   WHERE d.id = p_debtor_id
     AND is_account_member(d.account_id, 'agent')
   FOR UPDATE;

  IF v_account IS NULL THEN
    RAISE EXCEPTION 'El deudor no existe o no tienes acceso.' USING ERRCODE = 'P0002';
  END IF;

  SELECT p.id INTO v_me
    FROM public.profiles p
   WHERE p.user_id = auth.uid();

  IF v_assigned IS DISTINCT FROM v_me
     AND NOT is_account_member(v_account, 'admin') THEN
    RAISE EXCEPTION 'Solo el gestor asignado (o un admin) puede soltarlo.'
      USING ERRCODE = '42501';
  END IF;

  UPDATE public.collection_assignments
     SET status = 'reassigned'
   WHERE debtor_id = p_debtor_id
     AND status = 'active';

  UPDATE public.collection_debtors
     SET assigned_to = NULL,
         updated_at = NOW()
   WHERE id = p_debtor_id
     AND assigned_to IS NOT NULL;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count > 0;
END;
$$;
REVOKE ALL ON FUNCTION public.collection_release_debtor(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.collection_release_debtor(uuid) TO authenticated, service_role;

-- collection_renegotiate_promise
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
     AND public.is_account_member(account_id, 'agent')
   FOR UPDATE;

  IF v_prev.id IS NULL THEN
    RAISE EXCEPTION 'El acuerdo no existe o no tienes acceso.' USING ERRCODE = 'P0002';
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
REVOKE ALL ON FUNCTION public.collection_renegotiate_promise(uuid, numeric, date, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.collection_renegotiate_promise(uuid, numeric, date, text) TO authenticated, service_role;

-- collection_resolve_call_booking
CREATE OR REPLACE FUNCTION public.collection_resolve_call_booking(
  p_booking_id UUID,
  p_status TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_booking public.collection_call_bookings;
  v_me UUID;
BEGIN
  IF p_booking_id IS NULL OR p_status NOT IN ('completed', 'no_show', 'cancelled') THEN
    RAISE EXCEPTION 'Estado de cita inválido.' USING ERRCODE = '22023';
  END IF;

  SELECT b.* INTO v_booking
    FROM public.collection_call_bookings b
   WHERE b.id = p_booking_id
     AND public.is_account_member(b.account_id, 'agent')
   FOR UPDATE;

  IF v_booking.id IS NULL THEN
    RAISE EXCEPTION 'La cita no existe o no tienes acceso.' USING ERRCODE = 'P0002';
  END IF;

  IF v_booking.status <> 'booked' THEN
    RAISE EXCEPTION 'La cita ya está cerrada.' USING ERRCODE = 'P0001';
  END IF;

  IF p_status = 'cancelled' THEN
    SELECT p.id INTO v_me
      FROM public.profiles p
     WHERE p.user_id = auth.uid();
  END IF;

  UPDATE public.collection_call_bookings
     SET status = p_status,
         resolved_at = NOW(),
         cancelled_by = v_me,
         updated_at = NOW()
   WHERE id = v_booking.id;

  RETURN public.collection_booking_json(v_booking.id);
END;
$$;
REVOKE ALL ON FUNCTION public.collection_resolve_call_booking(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.collection_resolve_call_booking(uuid, text) TO authenticated, service_role;

-- collection_resolve_promise
CREATE OR REPLACE FUNCTION public.collection_resolve_promise(
  p_promise_id UUID,
  p_status TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_account UUID;
  v_current TEXT;
  v_debtor UUID;
  v_is_admin BOOLEAN;
  v_profile UUID;
  v_allowed BOOLEAN;
  v_resolved_at TIMESTAMPTZ;
BEGIN
  IF p_status NOT IN ('pending', 'kept', 'broken', 'cancelled') THEN
    RAISE EXCEPTION 'Estado de PTP inválido: %', p_status
      USING ERRCODE = '22023';
  END IF;

  SELECT p.account_id, p.status, p.debtor_id
    INTO v_account, v_current, v_debtor
    FROM public.collection_promises p
   WHERE p.id = p_promise_id
     AND is_account_member(p.account_id, 'agent')
   FOR UPDATE;

  IF v_account IS NULL THEN
    RAISE EXCEPTION 'La PTP no existe o no tienes acceso.' USING ERRCODE = 'P0002';
  END IF;

  v_is_admin := is_account_member(v_account, 'supervisor');

  IF p_status = 'pending' THEN
    -- Reapertura: solo supervisión y solo si estaba cerrada.
    IF NOT v_is_admin THEN
      RAISE EXCEPTION 'Solo un supervisor puede reabrir una PTP.'
        USING ERRCODE = '42501';
    END IF;
    IF v_current = 'pending' THEN
      RAISE EXCEPTION 'La PTP ya está abierta.' USING ERRCODE = 'P0001';
    END IF;
  ELSE
    -- Cierre: solo desde abierta, y solo el dueño del caso o un supervisor.
    IF v_current NOT IN ('pending', 'partial') THEN
      RAISE EXCEPTION 'La PTP ya está cerrada (%).', v_current
        USING ERRCODE = 'P0001';
    END IF;

    IF NOT v_is_admin THEN
      SELECT d.assigned_to
        INTO v_profile
        FROM public.collection_debtors d
       WHERE d.id = v_debtor;

      v_allowed :=
        EXISTS (
          SELECT 1
            FROM public.collection_promises p
           WHERE p.id = p_promise_id
             AND p.created_by = auth.uid()
        )
        OR EXISTS (
          SELECT 1
            FROM public.profiles pr
           WHERE pr.id = v_profile
             AND pr.user_id = auth.uid()
        );

      IF NOT v_allowed THEN
        RAISE EXCEPTION 'Solo el gestor del deudor o su supervisor puede cerrar esta PTP.'
          USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;

  UPDATE public.collection_promises
     SET status = p_status,
         resolved_at = CASE WHEN p_status = 'pending' THEN NULL ELSE NOW() END,
         updated_at = NOW()
   WHERE id = p_promise_id
   RETURNING resolved_at INTO v_resolved_at;

  RETURN jsonb_build_object(
    'id', p_promise_id,
    'status', p_status,
    'previous_status', v_current,
    'resolved_at', v_resolved_at
  );
END;
$$;
REVOKE ALL ON FUNCTION public.collection_resolve_promise(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.collection_resolve_promise(uuid, text) TO authenticated, service_role;

-- collection_whatsapp_target
CREATE OR REPLACE FUNCTION public.collection_whatsapp_target(p_debtor_id UUID)
RETURNS TABLE (
  debtor_id UUID,
  account_id UUID,
  contact_id UUID,
  conversation_id UUID,
  display_name TEXT,
  phone TEXT,
  phone_e164 TEXT,
  country TEXT,
  whatsapp_configured BOOLEAN,
  whatsapp_connected BOOLEAN,
  last_message_at TIMESTAMPTZ,
  last_message_text TEXT,
  last_message_sender TEXT,
  unread_count INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_debtor public.collection_debtors;
  v_contact UUID;
  v_contact_name TEXT;
  v_conv public.conversations;
  v_phone TEXT;
  v_digits TEXT;
  v_e164 TEXT;
  v_last_sender TEXT;
BEGIN
  SELECT d.* INTO v_debtor
    FROM public.collection_debtors d
   WHERE d.id = p_debtor_id
     AND is_account_member(d.account_id, 'agent');

  IF v_debtor.id IS NULL THEN
    RAISE EXCEPTION 'El deudor no existe o no tienes acceso.' USING ERRCODE = 'P0002';
  END IF;

  v_phone := COALESCE(
    NULLIF(btrim(v_debtor.phone_primary), ''),
    NULLIF(btrim(v_debtor.phone_secondary), '')
  );
  v_digits := public.collection_phone_digits(v_phone);

  -- Telefono primario con basura ("N/A") pero secundario usable.
  IF v_digits = '' THEN
    v_digits := public.collection_phone_digits(v_debtor.phone_secondary);
  END IF;

  -- Contacto ya vinculado, solo si sigue siendo de este negocio.
  IF v_debtor.contact_id IS NOT NULL THEN
    SELECT c.id, c.name
      INTO v_contact, v_contact_name
      FROM public.contacts c
     WHERE c.id = v_debtor.contact_id
       AND c.account_id = v_debtor.account_id;
  END IF;

  -- Vinculo por telefono cuando aun no hay contacto.
  IF v_contact IS NULL AND v_digits <> '' THEN
    SELECT c.id, c.name
      INTO v_contact, v_contact_name
      FROM public.contacts c
     WHERE c.account_id = v_debtor.account_id
       AND c.phone_normalized <> ''
       AND (
         c.phone_normalized = v_digits
         OR (
           length(v_digits) >= 10
           AND length(c.phone_normalized) >= 10
           AND right(c.phone_normalized, 10) = right(v_digits, 10)
         )
       )
     ORDER BY (c.phone_normalized = v_digits) DESC, c.created_at ASC
     LIMIT 1;
  END IF;

  IF v_contact IS NOT NULL
     AND v_debtor.contact_id IS DISTINCT FROM v_contact THEN
    UPDATE public.collection_debtors d
       SET contact_id = v_contact
     WHERE d.id = v_debtor.id;
  END IF;

  -- Hilo de WhatsApp mas reciente del contacto, de cualquier linea.
  IF v_contact IS NOT NULL THEN
    SELECT c.* INTO v_conv
      FROM public.conversations c
     WHERE c.account_id = v_debtor.account_id
       AND c.contact_id = v_contact
       AND c.channel = 'whatsapp'
     ORDER BY COALESCE(c.last_message_at, c.created_at) DESC,
              c.created_at DESC
     LIMIT 1;
  END IF;

  IF v_conv.id IS NOT NULL THEN
    SELECT m.sender_type INTO v_last_sender
      FROM public.messages m
     WHERE m.conversation_id = v_conv.id
     ORDER BY m.created_at DESC
     LIMIT 1;
  END IF;

  -- E.164. Venezuela: 04141234567 / 4141234567 / 584141234567
  -- producen +584141234567. Otros paises: se respeta el numero
  -- tal cual, sin inventar prefijos.
  IF v_digits = '' THEN
    v_e164 := NULL;
  ELSIF upper(COALESCE(NULLIF(btrim(v_debtor.country), ''), 'VE')) = 'VE' THEN
    IF length(v_digits) = 11 AND left(v_digits, 1) = '0' THEN
      v_e164 := '+58' || substr(v_digits, 2);
    ELSIF length(v_digits) = 10 THEN
      v_e164 := '+58' || v_digits;
    ELSE
      v_e164 := '+' || v_digits;
    END IF;
  ELSE
    v_e164 := '+' || v_digits;
  END IF;

  RETURN QUERY
  SELECT
    v_debtor.id,
    v_debtor.account_id,
    v_contact,
    v_conv.id,
    COALESCE(
      NULLIF(btrim(v_debtor.name), ''),
      NULLIF(btrim(v_contact_name), ''),
      'Deudor'
    ),
    v_phone,
    v_e164,
    COALESCE(NULLIF(btrim(v_debtor.country), ''), 'VE'),
    EXISTS (
      SELECT 1 FROM public.whatsapp_config w
       WHERE w.account_id = v_debtor.account_id
    ),
    EXISTS (
      SELECT 1 FROM public.whatsapp_config w
       WHERE w.account_id = v_debtor.account_id
         AND w.status = 'connected'
    ),
    v_conv.last_message_at,
    v_conv.last_message_text,
    v_last_sender,
    COALESCE(v_conv.unread_count, 0);
END;
$$;
REVOKE ALL ON FUNCTION public.collection_whatsapp_target(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.collection_whatsapp_target(uuid) TO authenticated, service_role;

-- merge_contacts
CREATE OR REPLACE FUNCTION public.merge_contacts(
  p_survivor uuid,
  p_loser uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_account        uuid;
  v_surv_lead      uuid;
  v_loser_lead     uuid;
  v_loser_name     text;
  v_loser_email    text;
  v_loser_document text;
  v_loser_company  text;
  v_loser_phone    text;
BEGIN
  -- Nada que hacer si falta algún id o son el mismo contacto.
  IF p_survivor IS NULL OR p_loser IS NULL OR p_survivor = p_loser THEN
    RETURN;
  END IF;

  SELECT account_id INTO v_account FROM contacts WHERE id = p_survivor;
  -- Mismo error si un contacto no existe, es de otra cuenta o el
  -- llamador no es miembro: no se revela la existencia de UUIDs ajenos.
  IF v_account IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM contacts WHERE id = p_loser AND account_id = v_account
     )
     OR NOT is_account_member(v_account, 'agent'::account_role_enum) THEN
    RAISE EXCEPTION 'Contacto no encontrado o sin permiso' USING ERRCODE = 'P0002';
  END IF;

  -- 1) Referencias directas al contacto (sin índices únicos). ---------
  UPDATE conversations                 SET contact_id = p_survivor WHERE contact_id = p_loser;
  UPDATE contact_notes                 SET contact_id = p_survivor WHERE contact_id = p_loser;
  UPDATE deals                         SET contact_id = p_survivor WHERE contact_id = p_loser;
  UPDATE broadcast_recipients          SET contact_id = p_survivor WHERE contact_id = p_loser;
  UPDATE automation_logs               SET contact_id = p_survivor WHERE contact_id = p_loser;
  UPDATE automation_pending_executions SET contact_id = p_survivor WHERE contact_id = p_loser;
  UPDATE activities                    SET contact_id = p_survivor WHERE contact_id = p_loser;
  UPDATE attachments                   SET contact_id = p_survivor WHERE contact_id = p_loser;
  UPDATE notes                         SET contact_id = p_survivor WHERE contact_id = p_loser;
  UPDATE notifications                 SET contact_id = p_survivor WHERE contact_id = p_loser;
  UPDATE receivables                   SET contact_id = p_survivor WHERE contact_id = p_loser;
  UPDATE leads                         SET converted_contact_id = p_survivor WHERE converted_contact_id = p_loser;
  UPDATE space_records
    SET entity_id = p_survivor
    WHERE entity_type = 'contact' AND entity_id = p_loser;

  -- 2) contact_tags: UNIQUE(contact_id, tag_id) — mover solo las que el
  --    superviviente no tenga ya; el resto se descarta.
  UPDATE contact_tags ct
    SET contact_id = p_survivor
    WHERE ct.contact_id = p_loser
      AND NOT EXISTS (
        SELECT 1 FROM contact_tags s
        WHERE s.contact_id = p_survivor AND s.tag_id = ct.tag_id
      );
  DELETE FROM contact_tags WHERE contact_id = p_loser;

  -- 3) contact_custom_values: UNIQUE(contact_id, custom_field_id) — el
  --    valor del superviviente gana en conflicto.
  UPDATE contact_custom_values cv
    SET contact_id = p_survivor
    WHERE cv.contact_id = p_loser
      AND NOT EXISTS (
        SELECT 1 FROM contact_custom_values s
        WHERE s.contact_id = p_survivor AND s.custom_field_id = cv.custom_field_id
      );
  DELETE FROM contact_custom_values WHERE contact_id = p_loser;

  -- 4) flow_runs: índice parcial UNIQUE por (cuenta, contacto) para los
  --    runs activos. Re-apuntar solo los NO activos; el run activo del
  --    perdedor queda NULL por su FK (ON DELETE SET NULL) al borrarlo.
  UPDATE flow_runs
    SET contact_id = p_survivor
    WHERE contact_id = p_loser AND status <> 'active';

  -- 5) Leads: "un lead por (cuenta, contacto)". ---------------------
  SELECT id INTO v_surv_lead
    FROM leads WHERE account_id = v_account AND contact_id = p_survivor LIMIT 1;
  SELECT id INTO v_loser_lead
    FROM leads WHERE account_id = v_account AND contact_id = p_loser LIMIT 1;

  IF v_loser_lead IS NOT NULL THEN
    IF v_surv_lead IS NULL THEN
      -- El superviviente no tenía lead: adoptar el del perdedor.
      UPDATE leads
        SET contact_id = p_survivor, updated_at = now()
        WHERE id = v_loser_lead;
    ELSE
      -- Ya hay lead: re-apuntar sus hijos y borrar el duplicado.
      UPDATE activities     SET lead_id = v_surv_lead WHERE lead_id = v_loser_lead;
      UPDATE notes          SET lead_id = v_surv_lead WHERE lead_id = v_loser_lead;
      UPDATE attachments    SET lead_id = v_surv_lead WHERE lead_id = v_loser_lead;
      UPDATE space_records
        SET entity_id = v_surv_lead
        WHERE entity_type = 'lead' AND entity_id = v_loser_lead;
      DELETE FROM leads WHERE id = v_loser_lead;
    END IF;
  END IF;

  -- 6) Guardar los datos del perdedor y borrarlo. -------------------
  SELECT name, email, document, company, phone
    INTO v_loser_name, v_loser_email, v_loser_document, v_loser_company, v_loser_phone
    FROM contacts WHERE id = p_loser;

  DELETE FROM contacts WHERE id = p_loser;

  -- 7) Rellenar huecos del superviviente (después del delete, para no
  --    chocar con el índice único de teléfono). Solo se copia lo que al
  --    superviviente le falte.
  UPDATE contacts
    SET name       = COALESCE(NULLIF(name, ''),      NULLIF(v_loser_name, '')),
        email      = COALESCE(NULLIF(email, ''),     NULLIF(v_loser_email, '')),
        document   = COALESCE(NULLIF(document, ''),  NULLIF(v_loser_document, '')),
        company    = COALESCE(NULLIF(company, ''),   NULLIF(v_loser_company, '')),
        phone      = CASE
                       WHEN COALESCE(phone, '') = '' THEN COALESCE(v_loser_phone, '')
                       ELSE phone
                     END,
        updated_at = now()
    WHERE id = p_survivor;
END;
$$;
REVOKE ALL ON FUNCTION public.merge_contacts(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.merge_contacts(uuid, uuid) TO authenticated, service_role;

-- record_campaign_attempt
CREATE OR REPLACE FUNCTION public.record_campaign_attempt(
  p_contact_id UUID,
  p_call_id UUID,
  p_outcome TEXT
) RETURNS SETOF public.outbound_campaign_contacts
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_account UUID;
  v_campaign UUID;
  v_max INT;
  v_outcome TEXT;
BEGIN
  v_outcome := lower(COALESCE(p_outcome, 'unknown'));
  IF v_outcome NOT IN ('answered', 'missed', 'failed', 'cancelled', 'unknown') THEN
    v_outcome := 'unknown';
  END IF;

  SELECT camp.account_id, camp.id, camp.max_attempts
    INTO v_account, v_campaign, v_max
    FROM public.outbound_campaign_contacts c
    JOIN public.outbound_campaigns camp ON camp.id = c.campaign_id
   WHERE c.id = p_contact_id
     AND is_account_member(camp.account_id, 'agent');

  IF v_account IS NULL THEN
    RAISE EXCEPTION 'El contacto de campaña no existe o no tienes acceso.' USING ERRCODE = 'P0002';
  END IF;

  -- Solo cierra contactos que están marcando: repetir la llamada al
  -- webhook no infla los intentos.
  RETURN QUERY
  WITH updated AS (
    UPDATE public.outbound_campaign_contacts c
       SET attempts = c.attempts + 1,
           last_attempt_at = NOW(),
           last_outcome = v_outcome,
           last_call_id = p_call_id,
           call_session_id = p_call_id,
           status = CASE
             WHEN v_outcome = 'answered' THEN 'called'
             WHEN c.attempts + 1 >= v_max THEN 'exhausted'
             ELSE 'pending'
           END,
           called_at = CASE
             WHEN v_outcome = 'answered' THEN NOW()
             ELSE c.called_at
           END,
           assigned_user_id = NULL,
           reserved_until = NULL
     WHERE c.id = p_contact_id
       AND c.status = 'dialing'
    RETURNING c.*
  )
  SELECT * FROM updated;

  IF FOUND THEN
    IF NOT EXISTS (
      SELECT 1
        FROM public.outbound_campaign_contacts
       WHERE campaign_id = v_campaign
         AND status IN ('pending', 'dialing')
    ) THEN
      UPDATE public.outbound_campaigns
         SET status = 'completed',
             completed_at = COALESCE(completed_at, NOW())
       WHERE id = v_campaign
         AND status = 'active';
    END IF;
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.record_campaign_attempt(uuid, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_campaign_attempt(uuid, uuid, text) TO authenticated, service_role;

-- collection_seed_account_defaults: un miembro (o service_role / trigger)
-- solo puede sembrar valores por defecto de SU negocio.
CREATE OR REPLACE FUNCTION public.collection_seed_account_defaults(p_account_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND pg_trigger_depth() = 0
     AND NOT public.is_account_member(p_account_id, 'agent') THEN
    RAISE EXCEPTION 'No tienes permiso sobre este negocio.' USING ERRCODE = '42501';
  END IF;

  INSERT INTO collection_settings (account_id, country_code, timezone, currency)
  VALUES (p_account_id, 'VE', 'America/Caracas', 'USD')
  ON CONFLICT (account_id) DO NOTHING;

  INSERT INTO collection_policies (
    account_id, tramo, max_discount_pct, max_attempts_per_day,
    ptp_max_days, min_down_payment_pct, target_recovery_pct
  ) VALUES
    (p_account_id, '1_15',   0,  3, 7,  0, 80),
    (p_account_id, '16_30',  5,  3, 7, 10, 70),
    (p_account_id, '31_60', 10,  4, 5, 15, 60),
    (p_account_id, '61_90', 15,  4, 3, 20, 50),
    (p_account_id, '90_plus', 25, 5, 2, 30, 40)
  ON CONFLICT (account_id, tramo) DO NOTHING;

  INSERT INTO collection_commission_rules (account_id, tramo, percentage)
  VALUES
    (p_account_id, '1_15', 0),
    (p_account_id, '16_30', 0),
    (p_account_id, '31_60', 0),
    (p_account_id, '61_90', 0),
    (p_account_id, '90_plus', 0)
  ON CONFLICT (account_id, tramo) DO NOTHING;
END;
$$;
REVOKE ALL ON FUNCTION public.collection_seed_account_defaults(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.collection_seed_account_defaults(uuid) TO authenticated, service_role;

-- ============================================================
-- Storage: solo miembros de la cuenta pueden subir avatares de
-- contacto dentro de la carpeta account-<id> de su negocio.
-- ============================================================
DROP POLICY IF EXISTS "Members upload contact avatars" ON storage.objects;
CREATE POLICY "Members upload contact avatars"
ON storage.objects
FOR INSERT
TO authenticated
WITH CHECK (
  bucket_id = 'contact-avatars'
  AND EXISTS (
    SELECT 1
      FROM public.profiles p
     WHERE p.user_id = auth.uid()
       AND ('account-' || p.account_id::text) = (storage.foldername(name))[1]
  )
);

-- ============================================================
-- Privilegios por defecto y defensa en profundidad
--
-- anon no necesita privilegios directos sobre tablas de public:
-- todo lo público pasa por RPCs SECURITY DEFINER y las rutas
-- públicas usan service_role en el servidor.
-- ============================================================
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON TABLES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON SEQUENCES FROM anon, authenticated;

DO $$
BEGIN
  BEGIN
    EXECUTE 'ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    EXECUTE 'ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    EXECUTE 'ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM PUBLIC, anon, authenticated';
    EXECUTE 'ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO service_role';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;

NOTIFY pgrst, 'reload schema';

COMMIT;
