-- ============================================================
-- 160_supervisor_permissions.sql — Permisos reales del rol Supervisor
--
-- Aplica sobre 159 (que solo agrega el valor 'supervisor' al enum).
--
-- Decisiones del negocio:
--   * Supervisor SÍ: bandeja/ATC, reasignar cartera, colas, formularios
--     de escalamiento, reglas de asignación, motivos de cierre,
--     supervisión y métricas de cobranza, adherencia/WFM en lectura.
--   * Supervisor NO: miembros/invitaciones, canales, IA, correo,
--     API keys, facturación, turnos (agent_shifts) ni aprobación de KB.
--   * Jerarquía: owner 5 > admin 4 > supervisor 3 > agent 2 > viewer 1.
--
-- is_account_member(..., 'admin') sigue exigiendo admin/owner en todo
-- lo estructural (RLS de configuraciones sensibles, RPCs de miembros,
-- etc.). Solo se abre a 'supervisor' lo operativo listado arriba.
--
-- Idempotente: se puede re-ejecutar.
-- ============================================================

-- ============================================================
-- 1. Jerarquía de roles (reemplaza 066)
-- ============================================================
CREATE OR REPLACE FUNCTION is_account_member(
  target_account_id UUID,
  min_role account_role_enum DEFAULT 'viewer'
) RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM profiles p
    JOIN account_members m
      ON m.user_id    = p.user_id
     AND m.account_id = p.account_id
    WHERE p.user_id = auth.uid()
      AND p.account_id = target_account_id
      AND CASE m.role
            WHEN 'owner'      THEN 5
            WHEN 'admin'      THEN 4
            WHEN 'supervisor' THEN 3
            WHEN 'agent'      THEN 2
            WHEN 'viewer'     THEN 1
          END
        >=
          CASE min_role
            WHEN 'owner'      THEN 5
            WHEN 'admin'      THEN 4
            WHEN 'supervisor' THEN 3
            WHEN 'agent'      THEN 2
            WHEN 'viewer'     THEN 1
          END
  );
$$;

ALTER FUNCTION is_account_member(UUID, account_role_enum) OWNER TO postgres;
GRANT EXECUTE ON FUNCTION is_account_member(UUID, account_role_enum)
  TO authenticated, service_role;

-- ============================================================
-- 2. POS: supervisor conserva los permisos por defecto de agente
-- ============================================================
CREATE OR REPLACE FUNCTION pos_default_permission(
  p_role TEXT,
  p_capability TEXT
)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN p_role IN ('owner', 'admin') THEN
      p_capability = ANY (pos_capability_keys())
    WHEN p_role IN ('agent', 'supervisor') THEN
      p_capability = ANY (ARRAY[
        'sell',
        'sell_credit',
        'apply_discount',
        'collect_credit',
        'issue_returns',
        'issue_invoices',
        'manage_customers',
        'manage_catalog',
        'manage_inventory',
        'manage_finance',
        'view_reports',
        'manage_shifts'
      ]::TEXT[])
    WHEN p_role = 'viewer' THEN
      p_capability = ANY (ARRAY['view_reports']::TEXT[])
    ELSE FALSE
  END;
$$;

-- ============================================================
-- 3. RLS operativa: colas, formularios, reglas y motivos de cierre
--    pasan de admin a supervisor (admin/owner siguen incluidos por
--    jerarquía). El resto de configuraciones sensibles NO cambia.
-- ============================================================
DROP POLICY IF EXISTS atc_queues_insert ON public.atc_queues;
CREATE POLICY atc_queues_insert ON public.atc_queues
  FOR INSERT WITH CHECK (is_account_member(account_id, 'supervisor'));
DROP POLICY IF EXISTS atc_queues_update ON public.atc_queues;
CREATE POLICY atc_queues_update ON public.atc_queues
  FOR UPDATE USING (is_account_member(account_id, 'supervisor'))
  WITH CHECK (is_account_member(account_id, 'supervisor'));
DROP POLICY IF EXISTS atc_queues_delete ON public.atc_queues;
CREATE POLICY atc_queues_delete ON public.atc_queues
  FOR DELETE USING (is_account_member(account_id, 'supervisor'));

DROP POLICY IF EXISTS atc_escalation_forms_insert ON public.atc_escalation_forms;
CREATE POLICY atc_escalation_forms_insert ON public.atc_escalation_forms
  FOR INSERT WITH CHECK (is_account_member(account_id, 'supervisor'));
DROP POLICY IF EXISTS atc_escalation_forms_update ON public.atc_escalation_forms;
CREATE POLICY atc_escalation_forms_update ON public.atc_escalation_forms
  FOR UPDATE USING (is_account_member(account_id, 'supervisor'))
  WITH CHECK (is_account_member(account_id, 'supervisor'));
DROP POLICY IF EXISTS atc_escalation_forms_delete ON public.atc_escalation_forms;
CREATE POLICY atc_escalation_forms_delete ON public.atc_escalation_forms
  FOR DELETE USING (is_account_member(account_id, 'supervisor'));

DROP POLICY IF EXISTS assignment_rules_insert ON public.assignment_rules;
CREATE POLICY assignment_rules_insert ON public.assignment_rules
  FOR INSERT WITH CHECK (is_account_member(account_id, 'supervisor'));
DROP POLICY IF EXISTS assignment_rules_update ON public.assignment_rules;
CREATE POLICY assignment_rules_update ON public.assignment_rules
  FOR UPDATE USING (is_account_member(account_id, 'supervisor'));
DROP POLICY IF EXISTS assignment_rules_delete ON public.assignment_rules;
CREATE POLICY assignment_rules_delete ON public.assignment_rules
  FOR DELETE USING (is_account_member(account_id, 'supervisor'));

DROP POLICY IF EXISTS close_reasons_insert ON public.close_reasons;
CREATE POLICY close_reasons_insert ON public.close_reasons
  FOR INSERT WITH CHECK (is_account_member(account_id, 'supervisor'));
DROP POLICY IF EXISTS close_reasons_update ON public.close_reasons;
CREATE POLICY close_reasons_update ON public.close_reasons
  FOR UPDATE USING (is_account_member(account_id, 'supervisor'));
DROP POLICY IF EXISTS close_reasons_delete ON public.close_reasons;
CREATE POLICY close_reasons_delete ON public.close_reasons
  FOR DELETE USING (is_account_member(account_id, 'supervisor'));

-- ============================================================
-- 4. RPCs de cobranza abiertas a supervisor
-- ============================================================

-- 4.1 Respuestas pendientes por gestor (129)
CREATE OR REPLACE FUNCTION public.collection_awaiting_replies(
  p_account_id UUID
)
RETURNS TABLE (
  agent_user_id UUID,
  agent_name TEXT,
  awaiting_count BIGINT,
  over_sla BIGINT,
  oldest_inbound_at TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  v_sla INT;
BEGIN
  IF NOT is_account_member(p_account_id, 'supervisor') THEN
    RAISE EXCEPTION 'Solo un supervisor puede ver las respuestas pendientes.'
      USING ERRCODE = '42501';
  END IF;

  SELECT s.response_sla_minutes
    INTO v_sla
    FROM public.collection_settings s
   WHERE s.account_id = p_account_id;

  v_sla := COALESCE(v_sla, 30);

  RETURN QUERY
  WITH wa AS (
    SELECT
      d.id AS debtor_id,
      MAX(m.created_at) FILTER (
        WHERE m.sender_type = 'customer'
      ) AS last_inbound_at,
      MAX(m.created_at) FILTER (
        WHERE m.sender_type <> 'customer'
      ) AS last_outbound_at
    FROM public.collection_debtors d
    JOIN public.conversations c
      ON c.account_id = d.account_id
     AND c.contact_id = d.contact_id
     AND c.channel = 'whatsapp'
    JOIN public.messages m ON m.conversation_id = c.id
    WHERE d.account_id = p_account_id
      AND d.contact_id IS NOT NULL
    GROUP BY d.id
  ),
  pending AS (
    SELECT
      d.assigned_to,
      w.last_inbound_at,
      GREATEST(
        0,
        FLOOR(EXTRACT(EPOCH FROM (NOW() - w.last_inbound_at)) / 60)
      )::INTEGER AS waiting_minutes
    FROM public.collection_debtors d
    JOIN wa w ON w.debtor_id = d.id
    WHERE d.account_id = p_account_id
      AND d.status <> 'pagado'
      AND COALESCE(w.last_inbound_at > w.last_outbound_at, FALSE)
  ),
  assigned AS (
    SELECT
      prof.user_id,
      COALESCE(
        NULLIF(btrim(am.display_name), ''),
        NULLIF(btrim(prof.full_name), ''),
        prof.email,
        'Sin nombre'
      )::TEXT AS name,
      COUNT(*)::BIGINT AS awaiting_count,
      COUNT(*) FILTER (
        WHERE p.waiting_minutes >= v_sla
      )::BIGINT AS over_sla,
      MIN(p.last_inbound_at) AS oldest_inbound_at
    FROM pending p
    JOIN public.profiles prof ON prof.id = p.assigned_to
    LEFT JOIN public.account_members am
      ON am.user_id = prof.user_id
     AND am.account_id = p_account_id
    GROUP BY prof.user_id, prof.full_name, prof.email, am.display_name
  ),
  unassigned AS (
    SELECT
      NULL::UUID AS user_id,
      'Sin asignar'::TEXT AS name,
      COUNT(*)::BIGINT AS awaiting_count,
      COUNT(*) FILTER (
        WHERE p.waiting_minutes >= v_sla
      )::BIGINT AS over_sla,
      MIN(p.last_inbound_at) AS oldest_inbound_at
    FROM pending p
    WHERE p.assigned_to IS NULL
  )
  SELECT
    rows.user_id,
    rows.name,
    rows.awaiting_count,
    rows.over_sla,
    rows.oldest_inbound_at
  FROM (
    SELECT * FROM assigned
    UNION ALL
    SELECT * FROM unassigned
  ) rows
  ORDER BY rows.awaiting_count DESC, rows.name ASC;
END;
$$;

-- 4.2 Resolver/reabrir PTP (131)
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
   FOR UPDATE;

  IF v_account IS NULL THEN
    RAISE EXCEPTION 'La PTP no existe.' USING ERRCODE = 'P0002';
  END IF;
  IF NOT is_account_member(v_account, 'agent') THEN
    RAISE EXCEPTION 'No perteneces a este negocio.' USING ERRCODE = '42501';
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

COMMENT ON FUNCTION public.collection_resolve_promise(UUID, TEXT) IS
  'Cierra (kept/broken/cancelled) o reabre (pending) una PTP validando dueño del caso o supervisor.';

-- 4.3 Cerrar PTP vencidas (131)
CREATE OR REPLACE FUNCTION public.collection_expire_promises(
  p_account_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tz TEXT;
  v_today DATE;
  v_closed INTEGER := 0;
BEGIN
  IF auth.role() <> 'service_role'
     AND NOT is_account_member(p_account_id, 'supervisor') THEN
    RAISE EXCEPTION 'Solo un supervisor puede cerrar las PTP vencidas.'
      USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(NULLIF(btrim(s.timezone), ''), 'America/Caracas')
    INTO v_tz
    FROM public.collection_settings s
   WHERE s.account_id = p_account_id;

  v_tz := COALESCE(v_tz, 'America/Caracas');
  BEGIN
    v_today := (NOW() AT TIME ZONE v_tz)::DATE;
  EXCEPTION WHEN OTHERS THEN
    v_tz := 'America/Caracas';
    v_today := (NOW() AT TIME ZONE v_tz)::DATE;
  END;

  WITH expired AS (
    UPDATE public.collection_promises
       SET status = 'broken',
           resolved_at = NOW(),
           updated_at = NOW()
     WHERE account_id = p_account_id
       AND status IN ('pending', 'partial')
       AND paid_amount < amount
       AND due_date < v_today
    RETURNING 1
  )
  SELECT COUNT(*) INTO v_closed FROM expired;

  RETURN jsonb_build_object(
    'closed', v_closed,
    'today', v_today,
    'timezone', v_tz
  );
END;
$$;

COMMENT ON FUNCTION public.collection_expire_promises(UUID) IS
  'Marca rotas las PTP vencidas con pago incompleto usando la fecha local del negocio.';

-- 4.4 Tablero por gestor (126)
CREATE OR REPLACE FUNCTION public.collection_supervisor_board(
  p_account_id UUID
)
RETURNS TABLE (
  user_id UUID,
  profile_id UUID,
  name TEXT,
  role TEXT,
  assigned_count BIGINT,
  balance_assigned NUMERIC,
  overdue_assigned NUMERIC,
  actions_today BIGINT,
  contacts_today BIGINT,
  ptp_today BIGINT,
  promises_due_today BIGINT,
  promises_overdue BIGINT,
  broken_promises_30d BIGINT,
  last_action_at TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  v_tz TEXT;
  v_today DATE;
BEGIN
  IF NOT is_account_member(p_account_id, 'supervisor') THEN
    RAISE EXCEPTION 'Solo un supervisor puede ver el tablero de cobranza.'
      USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(NULLIF(btrim(s.timezone), ''), 'America/Caracas')
    INTO v_tz
    FROM public.collection_settings s
   WHERE s.account_id = p_account_id;

  v_tz := COALESCE(v_tz, 'America/Caracas');
  BEGIN
    v_today := (NOW() AT TIME ZONE v_tz)::DATE;
  EXCEPTION WHEN OTHERS THEN
    -- Una zona mal escrita no debe tumbar el tablero.
    v_tz := 'America/Caracas';
    v_today := (NOW() AT TIME ZONE v_tz)::DATE;
  END;

  RETURN QUERY
  WITH members AS (
    SELECT
      m.user_id,
      p.id AS profile_id,
      m.role,
      COALESCE(
        NULLIF(btrim(m.display_name), ''),
        NULLIF(btrim(p.full_name), ''),
        p.email,
        'Sin nombre'
      )::TEXT AS name
    FROM public.account_members m
    LEFT JOIN public.profiles p ON p.user_id = m.user_id
    WHERE m.account_id = p_account_id
      AND m.role <> 'viewer'
  ),
  assigned AS (
    SELECT
      d.assigned_to AS profile_id,
      COUNT(*) AS assigned_count,
      COALESCE(SUM(s.balance), 0) AS balance_assigned,
      COALESCE(SUM(s.overdue_balance), 0) AS overdue_assigned
    FROM public.collection_debtors d
    LEFT JOIN public.v_collection_debtor_summary s ON s.id = d.id
    WHERE d.account_id = p_account_id
      AND d.status <> 'pagado'
      AND d.assigned_to IS NOT NULL
    GROUP BY d.assigned_to
  ),
  today_actions AS (
    SELECT
      a.user_id,
      COUNT(*) AS actions_today,
      COUNT(*) FILTER (
        WHERE a.level1_code IN ('contacted', 'third_party')
      ) AS contacts_today
    FROM public.collection_actions a
    WHERE a.account_id = p_account_id
      AND (a.created_at AT TIME ZONE v_tz)::DATE = v_today
    GROUP BY a.user_id
  ),
  today_ptp AS (
    SELECT
      pr.created_by AS user_id,
      COUNT(*) AS ptp_today
    FROM public.collection_promises pr
    WHERE pr.account_id = p_account_id
      AND pr.status <> 'cancelled'
      AND (pr.created_at AT TIME ZONE v_tz)::DATE = v_today
    GROUP BY pr.created_by
  ),
  portfolio_promises AS (
    SELECT
      d.assigned_to AS profile_id,
      COUNT(*) FILTER (
        WHERE pr.status IN ('pending', 'partial') AND pr.due_date = v_today
      ) AS promises_due_today,
      COUNT(*) FILTER (
        WHERE pr.status IN ('pending', 'partial') AND pr.due_date < v_today
      ) AS promises_overdue,
      COUNT(*) FILTER (
        WHERE pr.status = 'broken'
          AND COALESCE(pr.resolved_at, pr.updated_at) >= NOW() - INTERVAL '30 days'
      ) AS broken_promises_30d
    FROM public.collection_promises pr
    JOIN public.collection_debtors d ON d.id = pr.debtor_id
    WHERE pr.account_id = p_account_id
      AND d.assigned_to IS NOT NULL
    GROUP BY d.assigned_to
  ),
  last_action AS (
    SELECT a.user_id, MAX(a.created_at) AS last_action_at
    FROM public.collection_actions a
    WHERE a.account_id = p_account_id
    GROUP BY a.user_id
  )
  SELECT
    m.user_id,
    m.profile_id,
    m.name,
    m.role::TEXT,
    COALESCE(a.assigned_count, 0)::BIGINT,
    COALESCE(a.balance_assigned, 0),
    COALESCE(a.overdue_assigned, 0),
    COALESCE(ta.actions_today, 0)::BIGINT,
    COALESCE(ta.contacts_today, 0)::BIGINT,
    COALESCE(tp.ptp_today, 0)::BIGINT,
    COALESCE(pp.promises_due_today, 0)::BIGINT,
    COALESCE(pp.promises_overdue, 0)::BIGINT,
    COALESCE(pp.broken_promises_30d, 0)::BIGINT,
    la.last_action_at
  FROM members m
  LEFT JOIN assigned a ON a.profile_id = m.profile_id
  LEFT JOIN today_actions ta ON ta.user_id = m.user_id
  LEFT JOIN today_ptp tp ON tp.user_id = m.user_id
  LEFT JOIN portfolio_promises pp ON pp.profile_id = m.profile_id
  LEFT JOIN last_action la ON la.user_id = m.user_id
  ORDER BY
    CASE m.role WHEN 'agent' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END,
    COALESCE(ta.actions_today, 0) DESC,
    m.name ASC;
END;
$$;

-- 4.5 Promesas por vencer/vencidas (126)
CREATE OR REPLACE FUNCTION public.collection_supervisor_promises(
  p_account_id UUID,
  p_days INT DEFAULT 7,
  p_limit INT DEFAULT 100
)
RETURNS TABLE (
  promise_id UUID,
  debtor_id UUID,
  debtor_name TEXT,
  document_number TEXT,
  phone_primary TEXT,
  agent_user_id UUID,
  agent_name TEXT,
  amount NUMERIC,
  due_date DATE,
  status TEXT,
  days_left INT,
  credit_folio TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  v_tz TEXT;
  v_today DATE;
  v_days INT;
  v_limit INT;
BEGIN
  IF NOT is_account_member(p_account_id, 'supervisor') THEN
    RAISE EXCEPTION 'Solo un supervisor puede ver las promesas del equipo.'
      USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(NULLIF(btrim(s.timezone), ''), 'America/Caracas')
    INTO v_tz
    FROM public.collection_settings s
   WHERE s.account_id = p_account_id;

  v_tz := COALESCE(v_tz, 'America/Caracas');
  BEGIN
    v_today := (NOW() AT TIME ZONE v_tz)::DATE;
  EXCEPTION WHEN OTHERS THEN
    v_tz := 'America/Caracas';
    v_today := (NOW() AT TIME ZONE v_tz)::DATE;
  END;

  v_days := GREATEST(0, LEAST(COALESCE(p_days, 7), 60));
  v_limit := GREATEST(1, LEAST(COALESCE(p_limit, 100), 300));

  RETURN QUERY
  SELECT
    pr.id,
    d.id,
    d.name::TEXT,
    d.document_number::TEXT,
    d.phone_primary::TEXT,
    p.user_id,
    COALESCE(
      NULLIF(btrim(am.display_name), ''),
      NULLIF(btrim(p.full_name), ''),
      p.email,
      'Sin asignar'
    )::TEXT,
    pr.amount,
    pr.due_date,
    pr.status::TEXT,
    (pr.due_date - v_today)::INT,
    c.folio::TEXT
  FROM public.collection_promises pr
  JOIN public.collection_debtors d ON d.id = pr.debtor_id
  LEFT JOIN public.collection_credits c ON c.id = pr.credit_id
  LEFT JOIN public.profiles p ON p.id = d.assigned_to
  LEFT JOIN public.account_members am
    ON am.user_id = p.user_id
   AND am.account_id = p_account_id
  WHERE pr.account_id = p_account_id
    AND pr.status IN ('pending', 'partial')
    AND pr.due_date <= v_today + v_days
  ORDER BY pr.due_date ASC, pr.amount DESC, d.name ASC
  LIMIT v_limit;
END;
$$;

-- 4.6 Totales de cartera (126)
CREATE OR REPLACE FUNCTION public.collection_supervisor_totals(
  p_account_id UUID
)
RETURNS TABLE (
  portfolio_size BIGINT,
  portfolio_balance NUMERIC,
  portfolio_overdue NUMERIC,
  unassigned_count BIGINT,
  unassigned_balance NUMERIC,
  assigned_count BIGINT,
  agents_total BIGINT,
  agents_with_portfolio BIGINT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  v_size BIGINT := 0;
  v_balance NUMERIC := 0;
  v_overdue NUMERIC := 0;
  v_unassigned BIGINT := 0;
  v_unassigned_balance NUMERIC := 0;
  v_assigned BIGINT := 0;
  v_agents BIGINT := 0;
  v_agents_with BIGINT := 0;
BEGIN
  IF NOT is_account_member(p_account_id, 'supervisor') THEN
    RAISE EXCEPTION 'Solo un supervisor puede ver los totales de cobranza.'
      USING ERRCODE = '42501';
  END IF;

  SELECT
    COUNT(*),
    COALESCE(SUM(s.balance), 0),
    COALESCE(SUM(s.overdue_balance), 0),
    COUNT(*) FILTER (WHERE s.assigned_to IS NULL),
    COALESCE(SUM(s.balance) FILTER (WHERE s.assigned_to IS NULL), 0),
    COUNT(*) FILTER (WHERE s.assigned_to IS NOT NULL)
  INTO v_size, v_balance, v_overdue, v_unassigned, v_unassigned_balance, v_assigned
  FROM public.v_collection_debtor_summary s
  WHERE s.account_id = p_account_id
    AND s.status <> 'pagado';

  SELECT
    COUNT(*) FILTER (WHERE m.role = 'agent'),
    COUNT(*) FILTER (
      WHERE m.role = 'agent'
        AND EXISTS (
          SELECT 1
          FROM public.collection_debtors d
          JOIN public.profiles p ON p.id = d.assigned_to
          WHERE d.account_id = p_account_id
            AND d.status <> 'pagado'
            AND p.user_id = m.user_id
        )
    )
  INTO v_agents, v_agents_with
  FROM public.account_members m
  WHERE m.account_id = p_account_id;

  RETURN QUERY
  SELECT
    v_size,
    v_balance,
    v_overdue,
    v_unassigned,
    v_unassigned_balance,
    v_assigned,
    v_agents,
    v_agents_with;
END;
$$;

-- 4.7 Reasignar deudor (145, con alias explícito)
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
   FOR UPDATE;

  IF v_account IS NULL THEN
    RAISE EXCEPTION 'El deudor no existe.' USING ERRCODE = 'P0002';
  END IF;
  IF NOT is_account_member(v_account, 'supervisor') THEN
    RAISE EXCEPTION 'Solo un supervisor puede reasignar cartera.'
      USING ERRCODE = '42501';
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

-- 4.8 Reparto automático (126)
CREATE OR REPLACE FUNCTION public.collection_distribute_unassigned(
  p_account_id UUID,
  p_per_agent INT DEFAULT 10,
  p_segment TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_per INT;
  v_segment TEXT;
  v_agent RECORD;
  v_debtor RECORD;
  v_rows INT;
  v_total INT := 0;
  v_agents INT := 0;
  v_breakdown JSONB := '[]'::JSONB;
  v_available_agents INT := 0;
BEGIN
  IF NOT is_account_member(p_account_id, 'supervisor') THEN
    RAISE EXCEPTION 'Solo un supervisor puede repartir cartera.'
      USING ERRCODE = '42501';
  END IF;

  v_per := GREATEST(1, LEAST(COALESCE(p_per_agent, 10), 50));
  v_segment := NULLIF(btrim(COALESCE(p_segment, '')), '');
  IF v_segment IS NOT NULL AND v_segment NOT IN (
    'preventiva', 'temprana', 'media', 'tardia', 'critica'
  ) THEN
    v_segment := NULL;
  END IF;

  SELECT COUNT(*)
    INTO v_available_agents
    FROM public.account_members m
   WHERE m.account_id = p_account_id
     AND m.role = 'agent';

  IF v_available_agents = 0 THEN
    RAISE EXCEPTION 'No hay gestores con rol agente en este negocio. Invita o cambia el rol antes de repartir.'
      USING ERRCODE = 'P0001';
  END IF;

  FOR v_agent IN
    SELECT
      m.user_id,
      p.id AS profile_id,
      COALESCE(
        NULLIF(btrim(m.display_name), ''),
        NULLIF(btrim(p.full_name), ''),
        p.email,
        'Sin nombre'
      ) AS name
    FROM public.account_members m
    JOIN public.profiles p ON p.user_id = m.user_id
    WHERE m.account_id = p_account_id
      AND m.role = 'agent'
    ORDER BY (
      SELECT COUNT(*)
      FROM public.collection_debtors d
      WHERE d.account_id = p_account_id
        AND d.assigned_to = p.id
        AND d.status <> 'pagado'
    ) ASC, m.created_at ASC
  LOOP
    v_rows := 0;

    -- Se toma de a uno para que el bloqueo y la asignación ocurran en
    -- la misma transacción sin depender del orden de CTEs que mutan.
    FOR v_debtor IN
      SELECT d.id, d.priority_score
      FROM public.collection_debtors d
      WHERE d.account_id = p_account_id
        AND d.status <> 'pagado'
        AND d.assigned_to IS NULL
        AND (v_segment IS NULL OR d.segment = v_segment)
      ORDER BY d.priority_score DESC, d.created_at ASC
      LIMIT v_per
      FOR UPDATE SKIP LOCKED
    LOOP
      -- Por si quedó una asignación activa huérfana de un reparto
      -- anterior: se cierra antes de insertar la nueva.
      UPDATE public.collection_assignments
         SET status = 'reassigned'
       WHERE debtor_id = v_debtor.id
         AND status = 'active';

      UPDATE public.collection_debtors
         SET assigned_to = v_agent.profile_id,
             updated_at = NOW()
       WHERE id = v_debtor.id;

      INSERT INTO public.collection_assignments (
        account_id, debtor_id, user_id, queue, priority_score, reason
      ) VALUES (
        p_account_id, v_debtor.id, v_agent.profile_id, 'general',
        v_debtor.priority_score, 'Reparto automático desde supervisión'
      );

      v_rows := v_rows + 1;
    END LOOP;

    IF v_rows > 0 THEN
      v_total := v_total + v_rows;
      v_agents := v_agents + 1;
      v_breakdown := v_breakdown || jsonb_build_array(
        jsonb_build_object(
          'user_id', v_agent.user_id,
          'name', v_agent.name,
          'assigned', v_rows
        )
      );
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'assigned', v_total,
    'agents', v_agents,
    'per_agent', v_per,
    'segment', v_segment,
    'breakdown', v_breakdown
  );
END;
$$;


NOTIFY pgrst, 'reload schema';
