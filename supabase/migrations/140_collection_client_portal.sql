-- ============================================================
-- 140_collection_client_portal.sql — portal del cliente
--
-- El deudor recibe un enlace firmado y, sin crear cuenta, ve su
-- estado real: créditos, cuotas abiertas, pagos registrados y cómo
-- pagar. No ve documento, teléfono, correo ni datos de otros deudores.
--
-- * El token se genera en el servidor (32 bytes aleatorios) y en la
--   base solo se guarda su hash SHA-256. Quien lea la tabla no puede
--   reconstruir el enlace.
-- * Un token se puede revocar y vence; cada apertura deja
--   `last_used_at` y `use_count` para que el negocio vea si el
--   deudor lo está usando.
-- * `collection_portal_open` es SECURITY DEFINER y solo devuelve el
--   deudor dueño del token. Nunca recibe un id de deudor como
--   parámetro.
--
-- Idempotente.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.collection_portal_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  debtor_id UUID NOT NULL REFERENCES public.collection_debtors(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  last_used_at TIMESTAMPTZ,
  use_count INTEGER NOT NULL DEFAULT 0,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_collection_portal_tokens_debtor
  ON public.collection_portal_tokens(debtor_id, revoked_at, expires_at DESC);
CREATE INDEX IF NOT EXISTS idx_collection_portal_tokens_account
  ON public.collection_portal_tokens(account_id, created_at DESC);

ALTER TABLE public.collection_portal_tokens ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS collection_portal_tokens_select ON public.collection_portal_tokens;
DROP POLICY IF EXISTS collection_portal_tokens_insert ON public.collection_portal_tokens;
DROP POLICY IF EXISTS collection_portal_tokens_update ON public.collection_portal_tokens;
DROP POLICY IF EXISTS collection_portal_tokens_delete ON public.collection_portal_tokens;

-- Cualquier miembro ve los enlaces de su cuenta (sin el token: la
-- tabla solo guarda el hash). Crear y revocar requiere ser agente.
CREATE POLICY collection_portal_tokens_select ON public.collection_portal_tokens
  FOR SELECT USING (public.is_account_member(account_id));
CREATE POLICY collection_portal_tokens_insert ON public.collection_portal_tokens
  FOR INSERT WITH CHECK (public.is_account_member(account_id, 'agent'));
CREATE POLICY collection_portal_tokens_update ON public.collection_portal_tokens
  FOR UPDATE USING (public.is_account_member(account_id, 'agent'));
CREATE POLICY collection_portal_tokens_delete ON public.collection_portal_tokens
  FOR DELETE USING (public.is_account_member(account_id, 'agent'));

DROP TRIGGER IF EXISTS set_updated_at ON public.collection_portal_tokens;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.collection_portal_tokens
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- ============================================================
-- Apertura pública del portal.
--
-- Recibe el token en claro, calcula su SHA-256 y busca el registro.
-- Devuelve únicamente los datos del deudor al que pertenece el token.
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
        CASE WHEN i.due_date < CURRENT_DATE THEN i.total - i.paid_amount ELSE 0 END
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

GRANT SELECT, INSERT, UPDATE ON public.collection_portal_tokens TO authenticated;
GRANT ALL ON public.collection_portal_tokens TO service_role;
GRANT EXECUTE ON FUNCTION public.collection_portal_open(TEXT) TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
