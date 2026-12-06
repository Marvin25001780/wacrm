-- ============================================================
-- 145. collection_assign_debtor: misma referencia ambigua
--
-- Esta función (creada en 126) devuelve TABLE (debtor_id, ...), así
-- que `debtor_id` también es una variable de salida dentro del
-- cuerpo. El UPDATE a collection_assignments lo usaba sin calificar
-- y Postgres abortaba con 42702 al reasignar desde Supervisión.
--
-- Mismo arreglo que 144: alias explícito en el UPDATE. El resto de
-- la lógica (solo admin, no viewers, cierre de la asignación previa)
-- queda igual.
-- ============================================================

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
  IF NOT is_account_member(v_account, 'admin') THEN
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
