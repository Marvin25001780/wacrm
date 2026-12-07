-- ============================================================
-- 146_collection_promise_acceptance.sql — firma del acuerdo en el portal
--
-- Cierra el ciclo de la PTP sin depender de un proveedor externo
-- (ClickSign y similares). El deudor abre su portal, lee el acuerdo
-- congelado y lo acepta escribiendo su nombre. La base guarda:
--
--   * el texto exacto que leyó (nunca se regenera al mostrarlo),
--   * su huella SHA-256,
--   * el nombre escrito por el deudor,
--   * la fecha/hora, la IP y el agente del navegador,
--   * un código de comprobante para que el negocio lo cite.
--
-- Reglas:
--   * el token del portal identifica al deudor; la RPC no recibe un
--     debtor_id como parámetro;
--   * solo se aceptan PTP abiertas (pending/partial) y con vencimiento
--     de hoy en adelante, usando la zona del negocio;
--   * una PTP aceptada no se puede reescribir (monto, fecha o crédito);
--     si hay que cambiarla, se crea un acuerdo nuevo;
--   * la tabla no acepta INSERT/UPDATE/DELETE desde el navegador:
--     solo la RPC SECURITY DEFINER escribe.
--
-- Requiere 073, 074, 131, 140. Idempotente.
-- ============================================================

-- ============================================================
-- 0. Formato estable del monto (USD, coma decimal)
-- ============================================================
CREATE OR REPLACE FUNCTION public.collection_format_usd_text(p_amount NUMERIC)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT 'USD ' || translate(
    to_char(COALESCE(p_amount, 0), 'FM999999999990.00'),
    '.,',
    ',.'
  );
$$;

COMMENT ON FUNCTION public.collection_format_usd_text(NUMERIC) IS
  'Formato estable para el texto del acuerdo: USD 1234,56.';

-- ============================================================
-- 1. Texto canónico del acuerdo
--
-- La misma función alimenta el portal (lo que el deudor lee) y la RPC
-- de aceptación (lo que se guarda). Si cambia el texto, cambia para
-- acuerdos nuevos; los ya aceptados conservan su copia.
-- ============================================================
CREATE OR REPLACE FUNCTION public.collection_promise_agreement_text(
  p_business_name TEXT,
  p_debtor_name TEXT,
  p_credit_folio TEXT,
  p_credit_product TEXT,
  p_amount NUMERIC,
  p_due_date DATE
)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT format(
    E'ACUERDO DE PAGO\n\n'
    || E'Negocio: %s\n'
    || E'Deudor: %s\n'
    || E'Crédito: %s%s\n'
    || E'Monto comprometido: %s\n'
    || E'Fecha límite de pago: %s\n\n'
    || E'Yo, el deudor, me comprometo a pagar el monto indicado en la fecha límite. '
    || E'Este acuerdo no sustituye el saldo total de la cuenta ni genera intereses nuevos.\n\n'
    || E'La aceptación queda registrada con el nombre que escribo, la fecha y hora, '
    || E'mi dirección IP y una huella digital de este texto. El texto no cambia después de aceptado.',
    COALESCE(NULLIF(btrim(p_business_name), ''), 'El negocio'),
    COALESCE(NULLIF(btrim(p_debtor_name), ''), 'El deudor'),
    COALESCE(NULLIF(btrim(p_credit_folio), ''), 'Sin folio'),
    CASE
      WHEN NULLIF(btrim(COALESCE(p_credit_product, '')), '') IS NULL THEN ''
      ELSE ' · ' || btrim(p_credit_product)
    END,
    public.collection_format_usd_text(p_amount),
    to_char(p_due_date, 'DD/MM/YYYY')
  );
$$;

COMMENT ON FUNCTION public.collection_promise_agreement_text(TEXT, TEXT, TEXT, TEXT, NUMERIC, DATE) IS
  'Texto canónico que el deudor lee y acepta; se congela en la tabla de aceptaciones.';

-- ============================================================
-- 2. Aceptaciones
-- ============================================================
CREATE TABLE IF NOT EXISTS public.collection_promise_acceptances (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  debtor_id UUID NOT NULL REFERENCES public.collection_debtors(id) ON DELETE CASCADE,
  promise_id UUID NOT NULL UNIQUE REFERENCES public.collection_promises(id) ON DELETE CASCADE,
  portal_token_id UUID REFERENCES public.collection_portal_tokens(id) ON DELETE SET NULL,
  signer_name TEXT NOT NULL CHECK (length(btrim(signer_name)) BETWEEN 3 AND 120),
  agreement_text TEXT NOT NULL,
  agreement_hash TEXT NOT NULL,
  acceptance_code TEXT NOT NULL UNIQUE,
  accepted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ip_address TEXT,
  user_agent TEXT
);

CREATE INDEX IF NOT EXISTS idx_collection_promise_acceptances_debtor
  ON public.collection_promise_acceptances(debtor_id, accepted_at DESC);
CREATE INDEX IF NOT EXISTS idx_collection_promise_acceptances_account
  ON public.collection_promise_acceptances(account_id, accepted_at DESC);

ALTER TABLE public.collection_promise_acceptances ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS collection_promise_acceptances_select
  ON public.collection_promise_acceptances;

-- El equipo ve el comprobante de la firma. No hay políticas de
-- INSERT/UPDATE/DELETE: solo la RPC de abajo escribe.
CREATE POLICY collection_promise_acceptances_select
  ON public.collection_promise_acceptances
  FOR SELECT USING (public.is_account_member(account_id));

-- ============================================================
-- 3. Una PTP aceptada no se reescribe
--
-- Cerrar la PTP (kept/broken/cancelled) o registrar abonos sigue
-- funcionando. Lo que queda prohibido es cambiar el monto, la fecha,
-- el crédito, el deudor o el negocio que el deudor ya leyó y aceptó.
-- ============================================================
CREATE OR REPLACE FUNCTION public.collection_promise_acceptance_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF (NEW.amount IS DISTINCT FROM OLD.amount
      OR NEW.due_date IS DISTINCT FROM OLD.due_date
      OR NEW.credit_id IS DISTINCT FROM OLD.credit_id
      OR NEW.debtor_id IS DISTINCT FROM OLD.debtor_id
      OR NEW.account_id IS DISTINCT FROM OLD.account_id)
     AND EXISTS (
       SELECT 1
         FROM public.collection_promise_acceptances a
        WHERE a.promise_id = OLD.id
     )
  THEN
    RAISE EXCEPTION
      'La PTP ya fue aceptada por el deudor; no se puede cambiar el monto, la fecha, el crédito, el deudor ni el negocio. Crea un acuerdo nuevo.'
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS collection_promise_acceptance_guard
  ON public.collection_promises;
CREATE TRIGGER collection_promise_acceptance_guard
  BEFORE UPDATE ON public.collection_promises
  FOR EACH ROW EXECUTE FUNCTION public.collection_promise_acceptance_guard();

-- ============================================================
-- 4. Aceptación pública
--
-- El navegador manda el token, el id de la PTP y el nombre. La RPC
-- valida que la PTP sea del deudor dueño del token, congela el texto
-- y guarda la evidencia. Es idempotente: si ya estaba aceptada,
-- devuelve el comprobante existente sin duplicarlo.
-- ============================================================
CREATE OR REPLACE FUNCTION public.collection_portal_promise_accept(
  p_token TEXT,
  p_promise_id UUID,
  p_signer_name TEXT,
  p_ip TEXT DEFAULT NULL,
  p_user_agent TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_token public.collection_portal_tokens;
  v_promise public.collection_promises;
  v_existing public.collection_promise_acceptances;
  v_business_name TEXT;
  v_debtor_name TEXT;
  v_credit_folio TEXT;
  v_credit_product TEXT;
  v_name TEXT;
  v_text TEXT;
  v_hash TEXT;
  v_code TEXT;
  v_tz TEXT;
  v_today DATE;
  v_accepted public.collection_promise_acceptances;
BEGIN
  IF p_token IS NULL OR btrim(p_token) = '' OR p_promise_id IS NULL THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'not_found');
  END IF;

  SELECT t.* INTO v_token
    FROM public.collection_portal_tokens t
   WHERE t.token_hash = encode(sha256(convert_to(btrim(p_token), 'UTF8')), 'hex')
   FOR UPDATE;

  IF v_token.id IS NULL THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'not_found');
  END IF;
  IF v_token.revoked_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'revoked');
  END IF;
  IF v_token.expires_at <= NOW() THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'expired');
  END IF;

  -- Si ya existe, devolver el comprobante original. Se comprueba
  -- antes del estado para que el deudor pueda volver a consultarlo
  -- aunque la PTP ya se haya cerrado.
  SELECT a.* INTO v_existing
    FROM public.collection_promise_acceptances a
   WHERE a.promise_id = p_promise_id
     AND a.account_id = v_token.account_id
     AND a.debtor_id = v_token.debtor_id;

  IF v_existing.id IS NOT NULL THEN
    RETURN jsonb_build_object(
      'ok', TRUE,
      'already_accepted', TRUE,
      'acceptance', jsonb_build_object(
        'acceptance_code', v_existing.acceptance_code,
        'signer_name', v_existing.signer_name,
        'accepted_at', v_existing.accepted_at,
        'agreement_hash', v_existing.agreement_hash
      )
    );
  END IF;

  SELECT p.* INTO v_promise
    FROM public.collection_promises p
   WHERE p.id = p_promise_id
     AND p.account_id = v_token.account_id
     AND p.debtor_id = v_token.debtor_id
   FOR UPDATE;

  IF v_promise.id IS NULL THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'not_found');
  END IF;

  IF v_promise.status NOT IN ('pending', 'partial') THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'closed');
  END IF;

  SELECT
    COALESCE(NULLIF(btrim(s.timezone), ''), 'America/Caracas')
    INTO v_tz
    FROM public.collection_settings s
   WHERE s.account_id = v_token.account_id;
  v_tz := COALESCE(v_tz, 'America/Caracas');

  BEGIN
    v_today := (NOW() AT TIME ZONE v_tz)::DATE;
  EXCEPTION WHEN OTHERS THEN
    v_tz := 'America/Caracas';
    v_today := (NOW() AT TIME ZONE v_tz)::DATE;
  END;

  IF v_promise.due_date < v_today THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'past_due', 'today', v_today);
  END IF;

  v_name := btrim(regexp_replace(COALESCE(p_signer_name, ''), '\s+', ' ', 'g'));
  IF length(v_name) < 3 OR length(v_name) > 120 OR v_name ~ '[[:cntrl:]]' THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'invalid_name');
  END IF;

  SELECT a.name, d.name, c.folio, c.product
    INTO v_business_name, v_debtor_name, v_credit_folio, v_credit_product
    FROM public.accounts a
    JOIN public.collection_debtors d
      ON d.account_id = a.id
    JOIN public.collection_credits c
      ON c.id = v_promise.credit_id
     AND c.account_id = v_token.account_id
     AND c.debtor_id = v_token.debtor_id
   WHERE a.id = v_token.account_id
     AND d.id = v_token.debtor_id;

  v_text := public.collection_promise_agreement_text(
    v_business_name,
    v_debtor_name,
    v_credit_folio,
    v_credit_product,
    v_promise.amount,
    v_promise.due_date
  );
  v_hash := encode(sha256(convert_to(v_text, 'UTF8')), 'hex');
  v_code := 'PTP-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12));

  INSERT INTO public.collection_promise_acceptances (
    account_id,
    debtor_id,
    promise_id,
    portal_token_id,
    signer_name,
    agreement_text,
    agreement_hash,
    acceptance_code,
    accepted_at,
    ip_address,
    user_agent
  )
  VALUES (
    v_token.account_id,
    v_token.debtor_id,
    v_promise.id,
    v_token.id,
    v_name,
    v_text,
    v_hash,
    v_code,
    NOW(),
    left(NULLIF(btrim(COALESCE(p_ip, '')), ''), 64),
    left(NULLIF(btrim(COALESCE(p_user_agent, '')), ''), 500)
  )
  ON CONFLICT (promise_id) DO NOTHING
  RETURNING * INTO v_accepted;

  -- Carrera entre dos pestañas: la otra ganó. Devolver la suya.
  IF v_accepted.id IS NULL THEN
    SELECT a.* INTO v_accepted
      FROM public.collection_promise_acceptances a
     WHERE a.promise_id = p_promise_id;
  END IF;

  UPDATE public.collection_portal_tokens
     SET last_used_at = NOW(),
         use_count = use_count + 1
   WHERE id = v_token.id;

  RETURN jsonb_build_object(
    'ok', TRUE,
    'already_accepted', FALSE,
    'acceptance', jsonb_build_object(
      'acceptance_code', v_accepted.acceptance_code,
      'signer_name', v_accepted.signer_name,
      'accepted_at', v_accepted.accepted_at,
      'agreement_hash', v_accepted.agreement_hash
    )
  );
END;
$$;

COMMENT ON FUNCTION public.collection_portal_promise_accept(TEXT, UUID, TEXT, TEXT, TEXT) IS
  'Acepta una PTP desde el portal público con nombre, texto congelado, hash, IP y user-agent.';

-- ============================================================
-- 5. Portal: devolver también los acuerdos
--
-- Se reemplaza la función de 140 para incluir `agreements`. El resto
-- del contrato (saldo, créditos, pagos, instrucciones) no cambia.
-- ============================================================
CREATE OR REPLACE FUNCTION public.collection_portal_open(p_token TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_token public.collection_portal_tokens;
  v_payload JSONB;
  v_tz TEXT;
  v_today DATE;
BEGIN
  IF p_token IS NULL OR btrim(p_token) = '' THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'not_found');
  END IF;

  SELECT t.* INTO v_token
    FROM public.collection_portal_tokens t
   WHERE t.token_hash = encode(sha256(convert_to(btrim(p_token), 'UTF8')), 'hex')
   FOR UPDATE;

  IF v_token.id IS NULL THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'not_found');
  END IF;

  IF v_token.revoked_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'revoked');
  END IF;

  IF v_token.expires_at <= NOW() THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'expired');
  END IF;

  UPDATE public.collection_portal_tokens
     SET last_used_at = NOW(),
         use_count = use_count + 1
   WHERE id = v_token.id;

  SELECT COALESCE(NULLIF(btrim(s.timezone), ''), 'America/Caracas')
    INTO v_tz
    FROM public.collection_settings s
   WHERE s.account_id = v_token.account_id;
  v_tz := COALESCE(v_tz, 'America/Caracas');

  BEGIN
    v_today := (NOW() AT TIME ZONE v_tz)::DATE;
  EXCEPTION WHEN OTHERS THEN
    v_tz := 'America/Caracas';
    v_today := (NOW() AT TIME ZONE v_tz)::DATE;
  END;

  SELECT jsonb_build_object(
    'ok', TRUE,
    'expires_at', v_token.expires_at,
    'business_name', a.name,
    'debtor_name', d.name,
    'currency', 'USD',
    'total_balance', COALESCE(totals.balance, 0),
    'overdue_balance', COALESCE(totals.overdue, 0),
    'next_due_date', totals.next_due_date,
    'credits', COALESCE(credits.items, '[]'::jsonb),
    'payments', COALESCE(payments.items, '[]'::jsonb),
    'agreements', COALESCE(agreements.items, '[]'::jsonb),
    'pending_receipts', COALESCE(receipts.pending, 0),
    'payment_link_token', link.token,
    'instructions', jsonb_build_object(
      'enabled', COALESCE(ps.enabled, FALSE),
      'bank_name', ps.bank_name,
      'account_number', ps.account_number,
      'account_type', ps.account_type,
      'account_holder', ps.account_holder,
      'holder_document', ps.holder_document,
      'mobile_payment_phone', ps.mobile_payment_phone,
      'mobile_payment_bank', ps.mobile_payment_bank,
      'support_phone', ps.support_phone,
      'notes', ps.instructions
    )
  )
  INTO v_payload
  FROM public.accounts a
  JOIN public.collection_debtors d
    ON d.id = v_token.debtor_id
  LEFT JOIN public.collection_payment_settings ps
    ON ps.account_id = v_token.account_id
  LEFT JOIN LATERAL (
    SELECT
      SUM(i.total - i.paid_amount) AS balance,
      SUM(
        CASE WHEN i.due_date < v_today THEN i.total - i.paid_amount ELSE 0 END
      ) AS overdue,
      MIN(i.due_date) FILTER (WHERE i.total > i.paid_amount) AS next_due_date
    FROM public.collection_installments i
    WHERE i.debtor_id = v_token.debtor_id
      AND i.status IN ('pending', 'partial')
      AND i.total > i.paid_amount
  ) totals ON TRUE
  LEFT JOIN LATERAL (
    SELECT jsonb_agg(
      jsonb_build_object(
        'id', c.id,
        'folio', c.folio,
        'product', c.product,
        'total', c.total,
        'balance', COALESCE(b.balance, 0),
        'opened_at', c.opened_at,
        'installments', COALESCE(b.items, '[]'::jsonb)
      )
      ORDER BY c.created_at
    ) AS items
    FROM public.collection_credits c
    LEFT JOIN LATERAL (
      SELECT
        SUM(i.total - i.paid_amount) AS balance,
        jsonb_agg(
          jsonb_build_object(
            'number', i.number,
            'due_date', i.due_date,
            'total', i.total,
            'paid_amount', i.paid_amount,
            'balance', i.total - i.paid_amount,
            'status', i.status
          )
          ORDER BY i.due_date, i.number
        ) AS items
      FROM public.collection_installments i
      WHERE i.credit_id = c.id
        AND i.status IN ('pending', 'partial')
        AND i.total > i.paid_amount
    ) b ON TRUE
    WHERE c.debtor_id = v_token.debtor_id
      AND c.status <> 'cancelled'
      AND COALESCE(b.balance, 0) > 0
  ) credits ON TRUE
  LEFT JOIN LATERAL (
    SELECT jsonb_agg(
      jsonb_build_object(
        'amount', p.amount,
        'paid_at', p.paid_at,
        'method', p.method,
        'reference', p.reference
      )
      ORDER BY p.paid_at DESC, p.created_at DESC
    ) AS items
    FROM (
      SELECT src.*
        FROM public.collection_payments src
       WHERE src.debtor_id = v_token.debtor_id
       ORDER BY src.paid_at DESC, src.created_at DESC
       LIMIT 12
    ) p
  ) payments ON TRUE
  LEFT JOIN LATERAL (
    SELECT jsonb_agg(
      jsonb_build_object(
        'id', p.id,
        'amount', p.amount,
        'due_date', p.due_date,
        'credit_folio', c.folio,
        'credit_product', c.product,
        -- Si ya fue aceptada, se devuelve la copia congelada, no una
        -- regenerada con datos que pudieron cambiar después.
        'agreement_text', COALESCE(
          acc.agreement_text,
          public.collection_promise_agreement_text(
            a.name, d.name, c.folio, c.product, p.amount, p.due_date
          )
        ),
        'acceptance', CASE
          WHEN acc.id IS NULL THEN NULL
          ELSE jsonb_build_object(
            'acceptance_code', acc.acceptance_code,
            'signer_name', acc.signer_name,
            'accepted_at', acc.accepted_at,
            'agreement_hash', acc.agreement_hash
          )
        END
      )
      ORDER BY (acc.id IS NULL) DESC, p.due_date ASC, p.created_at ASC
    ) AS items
    FROM public.collection_promises p
    JOIN public.collection_credits c
      ON c.id = p.credit_id
     AND c.account_id = v_token.account_id
     AND c.debtor_id = v_token.debtor_id
    LEFT JOIN public.collection_promise_acceptances acc
      ON acc.promise_id = p.id
     AND acc.account_id = v_token.account_id
     AND acc.debtor_id = v_token.debtor_id
    WHERE p.debtor_id = v_token.debtor_id
      AND p.account_id = v_token.account_id
      AND (
        (p.status IN ('pending', 'partial') AND p.due_date >= v_today)
        OR acc.id IS NOT NULL
      )
  ) agreements ON TRUE
  LEFT JOIN LATERAL (
    SELECT COUNT(*) AS pending
      FROM public.collection_receipts r
     WHERE r.debtor_id = v_token.debtor_id
       AND r.status = 'pending'
  ) receipts ON TRUE
  LEFT JOIN LATERAL (
    SELECT l.token
      FROM public.collection_payment_links l
     WHERE l.debtor_id = v_token.debtor_id
       AND l.status = 'active'
       AND l.expires_at > NOW()
     ORDER BY l.created_at DESC
     LIMIT 1
  ) link ON TRUE
  WHERE a.id = v_token.account_id;

  RETURN COALESCE(v_payload, jsonb_build_object('ok', FALSE, 'reason', 'not_found'));
END;
$$;

-- ============================================================
-- 6. Permisos
-- ============================================================
REVOKE ALL ON FUNCTION public.collection_portal_promise_accept(TEXT, UUID, TEXT, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.collection_portal_open(TEXT) FROM PUBLIC;

ALTER FUNCTION public.collection_portal_promise_accept(TEXT, UUID, TEXT, TEXT, TEXT) OWNER TO postgres;
ALTER FUNCTION public.collection_portal_open(TEXT) OWNER TO postgres;

GRANT EXECUTE ON FUNCTION public.collection_portal_promise_accept(TEXT, UUID, TEXT, TEXT, TEXT)
  TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.collection_portal_open(TEXT)
  TO anon, authenticated, service_role;

REVOKE ALL ON public.collection_promise_acceptances FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.collection_promise_acceptances FROM authenticated;
GRANT SELECT ON public.collection_promise_acceptances TO authenticated;
GRANT ALL ON public.collection_promise_acceptances TO service_role;

NOTIFY pgrst, 'reload schema';

-- ============================================================
-- Rollback
--
--   DROP TRIGGER IF EXISTS collection_promise_acceptance_guard
--     ON public.collection_promises;
--   DROP FUNCTION IF EXISTS public.collection_promise_acceptance_guard();
--   DROP FUNCTION IF EXISTS public.collection_portal_promise_accept(TEXT, UUID, TEXT, TEXT, TEXT);
--   DROP TABLE IF EXISTS public.collection_promise_acceptances;
--   DROP FUNCTION IF EXISTS public.collection_promise_agreement_text(TEXT, TEXT, TEXT, TEXT, NUMERIC, DATE);
--   DROP FUNCTION IF EXISTS public.collection_format_usd_text(NUMERIC);
--   -- Volver a ejecutar el bloque 5 de 140 para el portal sin acuerdos.
--   NOTIFY pgrst, 'reload schema';
-- ============================================================
