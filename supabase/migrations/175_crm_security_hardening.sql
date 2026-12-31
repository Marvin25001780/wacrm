-- ============================================================
-- 175_crm_security_hardening.sql
--
-- Endurecimiento de permisos de funciones SQL (auditoria de
-- seguridad de produccion, dic. 2026).
--
-- Problema:
--   La actualizacion manual 030-048 concedio ALL PRIVILEGES sobre
--   TODAS las funciones de `public` a anon, authenticated y
--   service_role (y lo dejo como privilegio por defecto). Eso dejo
--   invocables sin sesion funciones internas SECURITY DEFINER como
--   merge_duplicate_contacts(), _bcast_bump(), record_webhook_failure(),
--   recompute_broadcast_counts(), increment_*_execution_count(),
--   claim_ai_reply_slot(), collection_seed_account_defaults() y
--   pos_can_for()/pos_require_for().
--
-- Solucion:
--   1. Quitar EXECUTE de PUBLIC y anon en todas las funciones de public.
--   2. Volver a conceder a anon SOLO las funciones publicas reales
--      (invitaciones, portal de deudores, pagar, catalogo publico y
--      resolucion de subdominio).
--   3. Quitar EXECUTE a authenticated en funciones que solo debe usar
--      el servidor (service_role).
--   4. Corregir pos_can_for(): el bypass sin JWT solo aplica a
--      service_role, nunca a anon.
--   5. Corregir claim_ai_reply_slot(): un usuario autenticado solo
--      puede reservar turnos de conversaciones de sus propios negocios.
--   6. Minimizar resolve_account_by_slug(): para anon solo confirma si
--      el slug existe; no devuelve account_id ni nombre del negocio.
--   7. Cerrar los privilegios por defecto para funciones futuras:
--      PUBLIC, anon y authenticated ya no reciben EXECUTE automatico;
--      cada migracion debe concederlo de forma explicita.
--
-- Idempotente.
-- ============================================================

BEGIN;

-- ------------------------------------------------------------
-- 1. Cerrar el grifo: ninguna funcion de public ejecutable por PUBLIC/anon
-- ------------------------------------------------------------
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC, anon;

-- service_role es el rol de servidor (nunca llega al navegador):
-- se mantiene con acceso a todas las funciones.
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO service_role;

-- ------------------------------------------------------------
-- 2. Funciones publicas reales (sin sesion)
-- ------------------------------------------------------------
GRANT EXECUTE ON FUNCTION public.resolve_account_by_slug(text) TO anon;
GRANT EXECUTE ON FUNCTION public.peek_invitation(text) TO anon;

GRANT EXECUTE ON FUNCTION public.collection_portal_open(text) TO anon;
GRANT EXECUTE ON FUNCTION public.collection_portal_booking_options(text) TO anon;
GRANT EXECUTE ON FUNCTION public.collection_portal_book_call(text, timestamptz, text, text, text) TO anon;
GRANT EXECUTE ON FUNCTION public.collection_portal_cancel_call(text, uuid) TO anon;
GRANT EXECUTE ON FUNCTION public.collection_portal_promise_accept(text, uuid, text, text, text) TO anon;
GRANT EXECUTE ON FUNCTION public.collection_payment_link_public(text) TO anon;
GRANT EXECUTE ON FUNCTION public.collection_receipt_submit(text, numeric, date, text, text, text, text, text, text) TO anon;
GRANT EXECUTE ON FUNCTION public.mkt_public_catalog(text, text, text, integer) TO anon;

-- Las mismas (y el resto del CRM) siguen disponibles con sesion.
GRANT EXECUTE ON FUNCTION public.resolve_account_by_slug(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.peek_invitation(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.redeem_invitation(text) TO authenticated;

-- Helpers de RLS: las politicas de las tablas (y de Storage) los invocan
-- tambien al evaluar una consulta anon. Dependen de auth.uid(), que es
-- NULL para anon, asi que siempre devuelven FALSE; no exponen datos.
GRANT EXECUTE ON FUNCTION public.is_account_member(uuid, account_role_enum) TO anon;
GRANT EXECUTE ON FUNCTION public.is_account_affiliate(uuid) TO anon;
GRANT EXECUTE ON FUNCTION public.pos_is_member(uuid) TO anon;

-- ------------------------------------------------------------
-- 3. Funciones internas: solo service_role (ni anon ni authenticated)
-- ------------------------------------------------------------
REVOKE ALL ON FUNCTION public.merge_duplicate_contacts() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.merge_duplicate_contacts() TO service_role;

REVOKE ALL ON FUNCTION public._bcast_bump(uuid, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._bcast_bump(uuid, text, integer) TO service_role;

REVOKE ALL ON FUNCTION public.recompute_broadcast_counts(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.recompute_broadcast_counts(uuid) TO service_role;

REVOKE ALL ON FUNCTION public.record_webhook_failure(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_webhook_failure(uuid, integer) TO service_role;

REVOKE ALL ON FUNCTION public.increment_automation_execution_count(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.increment_automation_execution_count(uuid) TO service_role;

REVOKE ALL ON FUNCTION public.increment_flow_execution_count(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.increment_flow_execution_count(uuid) TO service_role;

REVOKE ALL ON FUNCTION public.pos_require_for(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pos_require_for(uuid, text) TO service_role;

REVOKE ALL ON FUNCTION public.collection_seed_new_account() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.collection_seed_new_account() TO service_role;

-- ------------------------------------------------------------
-- 4. RPCs del CRM que siguen usando el navegador autenticado
-- ------------------------------------------------------------
REVOKE ALL ON FUNCTION public.pos_can_for(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pos_can_for(uuid, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.claim_ai_reply_slot(uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_ai_reply_slot(uuid, integer) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.collection_seed_account_defaults(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.collection_seed_account_defaults(uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.filter_contacts_by_tags(uuid[], text, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.filter_contacts_by_tags(uuid[], text, integer, integer) TO authenticated, service_role;

-- ------------------------------------------------------------
-- 5. pos_can_for: el bypass sin JWT es exclusivo de service_role
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.pos_can_for(
  p_account_id UUID,
  p_capability TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  v_user UUID := auth.uid();
  v_role TEXT;
  v_allowed BOOLEAN;
BEGIN
  -- Solo el rol de servidor (webhooks, crons, rutas internas) omite
  -- el control de permisos. Anon y un JWT sin usuario NO pasan.
  IF auth.role() = 'service_role' THEN
    RETURN TRUE;
  END IF;

  IF v_user IS NULL THEN
    RETURN FALSE;
  END IF;

  IF p_account_id IS NULL THEN
    RETURN FALSE;
  END IF;

  IF NOT (p_capability = ANY (pos_capability_keys())) THEN
    RETURN FALSE;
  END IF;

  SELECT account_role::text INTO v_role
    FROM profiles
   WHERE user_id = v_user
     AND account_id = p_account_id
   LIMIT 1;

  IF v_role IS NULL THEN
    RETURN FALSE;
  END IF;

  SELECT allowed INTO v_allowed
    FROM pos_permissions
   WHERE account_id = p_account_id
     AND user_id = v_user
     AND capability = p_capability;

  IF FOUND THEN
    RETURN v_allowed;
  END IF;

  RETURN pos_default_permission(v_role, p_capability);
END;
$$;
ALTER FUNCTION public.pos_can_for(uuid, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.pos_can_for(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pos_can_for(uuid, text) TO authenticated, service_role;

-- ------------------------------------------------------------
-- 6. claim_ai_reply_slot: solo conversaciones propias o service_role
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.claim_ai_reply_slot(
  conversation_id uuid,
  max_replies integer
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_account_id uuid;
  v_claimed boolean;
BEGIN
  IF auth.role() <> 'service_role' THEN
    SELECT c.account_id INTO v_account_id
      FROM public.conversations c
     WHERE c.id = claim_ai_reply_slot.conversation_id;
    IF v_account_id IS NULL
       OR NOT public.is_account_member(v_account_id, 'agent') THEN
      -- Mismo resultado que un cupo agotado: no revela si el hilo existe.
      RETURN FALSE;
    END IF;
  END IF;

  WITH claimed AS (
    UPDATE public.conversations
       SET ai_reply_count = ai_reply_count + 1
     WHERE id = claim_ai_reply_slot.conversation_id
       AND ai_reply_count < claim_ai_reply_slot.max_replies
    RETURNING 1
  )
  SELECT EXISTS (SELECT 1 FROM claimed) INTO v_claimed;
  RETURN v_claimed;
END;
$$;
ALTER FUNCTION public.claim_ai_reply_slot(uuid, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.claim_ai_reply_slot(uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_ai_reply_slot(uuid, integer) TO authenticated, service_role;

-- ------------------------------------------------------------
-- 7. resolve_account_by_slug: sin sesion no revela UUID ni nombre
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.resolve_account_by_slug(p_slug TEXT)
RETURNS TABLE (
  account_id UUID,
  account_name TEXT,
  account_slug TEXT,
  is_member BOOLEAN,
  role TEXT,
  is_active BOOLEAN
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    CASE WHEN auth.uid() IS NULL THEN NULL::UUID ELSE a.id END AS account_id,
    CASE WHEN auth.uid() IS NULL THEN NULL::TEXT ELSE a.name END AS account_name,
    a.slug AS account_slug,
    EXISTS (
      SELECT 1
      FROM public.account_members m
      WHERE m.account_id = a.id AND m.user_id = auth.uid()
    ) AS is_member,
    CASE WHEN auth.uid() IS NULL THEN NULL::TEXT ELSE (
      SELECT m.role::text
      FROM public.account_members m
      WHERE m.account_id = a.id AND m.user_id = auth.uid()
      LIMIT 1
    ) END AS role,
    EXISTS (
      SELECT 1
      FROM public.profiles p
      WHERE p.user_id = auth.uid() AND p.account_id = a.id
    ) AS is_active
  FROM public.accounts a
  WHERE a.slug = lower(btrim(p_slug))
  LIMIT 1;
$$;
ALTER FUNCTION public.resolve_account_by_slug(TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.resolve_account_by_slug(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.resolve_account_by_slug(TEXT) TO anon, authenticated, service_role;

-- ------------------------------------------------------------
-- 8. Privilegios por defecto: nada nuevo nace ejecutable por PUBLIC/anon/auth
-- ------------------------------------------------------------
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT EXECUTE ON FUNCTIONS TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
