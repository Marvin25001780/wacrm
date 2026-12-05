-- ============================================================
-- 144. collection_claim_debtor: referencia ambigua a debtor_id
--
-- La función declara RETURNS TABLE (debtor_id, assigned_to, ...),
-- así que esos nombres existen como variables de salida. El UPDATE
-- a collection_assignments usaba `WHERE debtor_id = p_debtor_id`
-- sin calificar: PostgreSQL no podía decidir entre la variable de
-- salida y la columna de la tabla y abortaba con
--   column reference "debtor_id" is ambiguous  (SQLSTATE 42702)
-- al pulsar "Tomar" en la consola.
--
-- Se reemplaza la función calificando la tabla con un alias. El
-- resto de la lógica (bloqueo, permisos, reasignación de admin y
-- retorno) queda igual.
-- ============================================================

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
   FOR UPDATE;

  IF v_account IS NULL THEN
    RAISE EXCEPTION 'El deudor no existe.' USING ERRCODE = 'P0002';
  END IF;
  IF NOT is_account_member(v_account, 'agent') THEN
    RAISE EXCEPTION 'No perteneces a este negocio.' USING ERRCODE = '42501';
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
