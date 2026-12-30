-- ============================================================
-- 167_fix_delete_workspace_pos_guard.sql — Permite eliminar un
-- negocio aunque tenga datos de POS.
--
-- Síntoma: la UI mostraba "No se pudo eliminar el negocio" (500).
-- Postgres registraba:
--
--   ERROR P0001: No tienes permiso para: Gestionar inventario y compras
--
-- Causa: `delete_workspace` (111) reubica los perfiles a otro
-- negocio ANTES de ejecutar `DELETE FROM accounts`. El borrado en
-- cascada de las tablas del POS dispara los triggers de
-- `pos_guard_table_capability` (106), que llaman a `pos_can_for()`
-- con el negocio que se está borrando. Como el perfil del dueño ya
-- apunta a otro negocio, `pos_can_for()` devuelve FALSE y el trigger
-- aborta toda la eliminación.
--
-- Corregido en dos capas:
--   1. `delete_workspace` marca la transacción con
--      `app.deleting_account_id` justo antes del DELETE.
--   2. `pos_guard_table_capability` deja pasar los DELETE en cascada
--      cuando esa marca corresponde al negocio (y, como respaldo,
--      cuando la cuenta ya no existe). Los permisos del POS siguen
--      aplicándose igual para cualquier otro borrado.
--
-- Idempotente. Requiere 106, 111 y 165.
-- ============================================================

CREATE OR REPLACE FUNCTION public.pos_guard_table_capability()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_capability TEXT;
  v_account UUID;
BEGIN
  v_capability := CASE TG_TABLE_NAME
    WHEN 'pos_sale_returns' THEN 'issue_returns'
    WHEN 'pos_sale_return_items' THEN 'issue_returns'
    WHEN 'pos_inventory_docs' THEN 'manage_inventory'
    WHEN 'pos_inventory_doc_items' THEN 'manage_inventory'
    WHEN 'pos_shifts' THEN 'manage_shifts'
    WHEN 'pos_fixed_expenses' THEN 'manage_finance'
    WHEN 'pos_fixed_expense_payments' THEN 'manage_finance'
    WHEN 'pos_supplier_payments' THEN 'manage_finance'
    WHEN 'pos_fiscal_credit_notes' THEN 'issue_invoices'
    ELSE NULL
  END;

  IF v_capability IS NULL THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    v_account := OLD.account_id;
  ELSE
    v_account := NEW.account_id;
  END IF;

  -- Borrado en cascada de todo un negocio (delete_workspace).
  IF TG_OP = 'DELETE' THEN
    IF current_setting('app.deleting_account_id', true) = v_account::text THEN
      RETURN OLD;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.accounts a WHERE a.id = v_account) THEN
      RETURN OLD;
    END IF;
  END IF;

  PERFORM pos_require_for(v_account, v_capability);

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.pos_guard_table_capability() OWNER TO postgres;

-- Misma versión de delete_workspace que 111, más la marca de
-- borrado en curso antes del DELETE de la cuenta.
CREATE OR REPLACE FUNCTION public.delete_workspace(
  p_account_id UUID,
  p_confirm_name TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor UUID := auth.uid();
  v_name TEXT;
  v_caller_role TEXT;
  v_caller_active UUID;
  v_other_memberships INTEGER;
  v_user_ids UUID[];
  v_uid UUID;
  v_member_name TEXT;
  v_member_email TEXT;
  v_next_account UUID;
  v_next_role account_role_enum;
  v_new_account UUID;
  v_was_active BOOLEAN;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'No autenticado' USING ERRCODE = '42501';
  END IF;

  IF p_account_id IS NULL THEN
    RAISE EXCEPTION 'Falta el negocio' USING ERRCODE = '22023';
  END IF;

  -- Bloquea la fila: evita que un renombrado concurrente invalide la
  -- confirmación a mitad de la operación.
  SELECT name INTO v_name
    FROM accounts
   WHERE id = p_account_id
   FOR UPDATE;

  IF v_name IS NULL THEN
    RAISE EXCEPTION 'El negocio no existe' USING ERRCODE = '22023';
  END IF;

  -- Dueño del negocio objetivo (no solo de su cuenta activa).
  SELECT role::text INTO v_caller_role
    FROM account_members
   WHERE user_id = v_actor
     AND account_id = p_account_id
   LIMIT 1;

  IF v_caller_role IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'Solo el dueño puede eliminar este negocio'
      USING ERRCODE = '42501';
  END IF;

  IF btrim(COALESCE(p_confirm_name, '')) <> v_name THEN
    RAISE EXCEPTION 'El nombre de confirmación no coincide con el del negocio'
      USING ERRCODE = '22023';
  END IF;

  -- No puede quedarse sin ningún negocio.
  SELECT COUNT(*) INTO v_other_memberships
    FROM account_members
   WHERE user_id = v_actor
     AND account_id <> p_account_id;

  IF v_other_memberships = 0 THEN
    RAISE EXCEPTION 'No puedes eliminar tu único negocio'
      USING ERRCODE = '22023';
  END IF;

  SELECT account_id INTO v_caller_active
    FROM profiles
   WHERE user_id = v_actor;

  v_was_active := (v_caller_active = p_account_id);

  -- Permite tocar `profiles` (trigger protect_profile_tenancy, 066).
  PERFORM set_config('app.tenancy_write', 'on', true);

  -- Reubicar a TODOS los perfiles cuya cuenta activa es la que se va a
  -- borrar. Sin esto, el DELETE de `accounts` los eliminaría en
  -- cascada y sus usuarios se quedarían sin perfil ni acceso.
  --
  -- Primero se materializa la lista de usuarios: actualizar `profiles`
  -- mientras se recorre la misma tabla con un cursor puede re-ver filas.
  SELECT array_agg(p.user_id)
    INTO v_user_ids
    FROM profiles p
   WHERE p.account_id = p_account_id;

  FOREACH v_uid IN ARRAY COALESCE(v_user_ids, ARRAY[]::UUID[])
  LOOP
    SELECT p.full_name, p.email
      INTO v_member_name, v_member_email
      FROM profiles p
     WHERE p.user_id = v_uid;

    v_next_account := NULL;
    v_next_role := NULL;

    -- Preferimos un negocio donde sea dueño; si no, el más antiguo.
    SELECT m.account_id, m.role
      INTO v_next_account, v_next_role
      FROM account_members m
     WHERE m.user_id = v_uid
       AND m.account_id <> p_account_id
     ORDER BY (m.role = 'owner') DESC, m.created_at ASC
     LIMIT 1;

    IF v_next_account IS NULL THEN
      -- Sin otra pertenencia: cuenta personal, igual que el registro.
      INSERT INTO accounts (name, owner_user_id)
      VALUES (
        COALESCE(NULLIF(v_member_name, ''), v_member_email, 'Mi negocio'),
        v_uid
      )
      RETURNING id INTO v_new_account;

      INSERT INTO account_members (user_id, account_id, role)
      VALUES (v_uid, v_new_account, 'owner')
      ON CONFLICT (user_id, account_id) DO UPDATE SET role = 'owner';

      v_next_account := v_new_account;
      v_next_role := 'owner';
    END IF;

    UPDATE profiles
       SET account_id   = v_next_account,
           account_role = v_next_role
     WHERE user_id = v_uid;
  END LOOP;

  -- Marca el borrado en curso para que los triggers de permisos del
  -- POS no bloqueen las cascadas (167).
  PERFORM set_config('app.deleting_account_id', p_account_id::text, true);

  -- Todos los perfiles ya apuntan a otro negocio; el borrado en
  -- cascada solo se lleva datos del negocio, no personas.
  DELETE FROM accounts WHERE id = p_account_id;

  RETURN jsonb_build_object(
    'deleted_account_id', p_account_id,
    'was_active', v_was_active,
    'active_account_id', (
      SELECT account_id FROM profiles WHERE user_id = v_actor
    )
  );
END;
$$;

ALTER FUNCTION public.delete_workspace(UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.delete_workspace(UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.delete_workspace(UUID, TEXT) TO authenticated;

NOTIFY pgrst, 'reload schema';

-- ============================================================
-- Rollback
--
--   Reaplicar 111_delete_workspace.sql y
--   106_pos_permissions.sql (sección 8).
-- ============================================================
