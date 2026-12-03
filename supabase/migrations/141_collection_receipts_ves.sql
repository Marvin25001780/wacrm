-- ============================================================
-- 141_collection_receipts_ves.sql — cobros en bolívares con tasa
--
-- Hasta ahora un comprobante en VES se dejaba en el chat para
-- corrección humana. Este bloque cierra ese hueco:
--
-- * La cartera sigue en USD: `collection_receipts.amount` y
--   `collection_payments.amount` no cambian de significado.
-- * El comprobante guarda además la moneda original, el monto en esa
--   moneda, la tasa aplicada y su fecha/fuente.
-- * La tasa sale de `exchange_rates` (la misma que usa el POS, con
--   BCV o manual). Nunca se inventa: si no hay tasa, se rechaza el
--   comprobante con un mensaje claro.
-- * El servidor convierte, no el navegador: el deudor solo elige la
--   moneda y escribe el monto.
--
-- Idempotente.
-- ============================================================

-- ============================================================
-- 1. Columnas de moneda original en comprobantes y movimientos
-- ============================================================
ALTER TABLE public.collection_receipts
  ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'USD',
  ADD COLUMN IF NOT EXISTS amount_original NUMERIC(14, 2),
  ADD COLUMN IF NOT EXISTS exchange_rate NUMERIC(18, 6),
  ADD COLUMN IF NOT EXISTS rate_date DATE,
  ADD COLUMN IF NOT EXISTS rate_source TEXT;

-- La conciliación (139) puede no estar aplicada todavía; en ese caso
-- esta parte se omite sin romper la migración.
DO $$
BEGIN
  IF to_regclass('public.collection_bank_movements') IS NOT NULL THEN
    ALTER TABLE public.collection_bank_movements
      ADD COLUMN IF NOT EXISTS amount_original NUMERIC(14, 2),
      ADD COLUMN IF NOT EXISTS exchange_rate NUMERIC(18, 6),
      ADD COLUMN IF NOT EXISTS rate_date DATE;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'collection_receipts_currency_check'
  ) THEN
    ALTER TABLE public.collection_receipts
      ADD CONSTRAINT collection_receipts_currency_check
      CHECK (currency IN ('USD', 'VES'));
  END IF;

  -- Un comprobante en bolívares debe traer monto original y tasa.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'collection_receipts_ves_consistency'
  ) THEN
    ALTER TABLE public.collection_receipts
      ADD CONSTRAINT collection_receipts_ves_consistency
      CHECK (
        currency = 'USD'
        OR (
          amount_original IS NOT NULL
          AND amount_original > 0
          AND exchange_rate IS NOT NULL
          AND exchange_rate > 0
        )
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_collection_receipts_currency
  ON public.collection_receipts(account_id, currency, created_at DESC);

-- ============================================================
-- 2. Tasa aplicable a una fecha
--
-- Toma la última tasa con `rate_date` <= la fecha pedida (los bancos
-- no publican sábados ni domingos: se usa la del viernes). Si no hay
-- ninguna anterior, usa la más reciente registrada y devuelve su
-- fecha para que la UI la muestre tal cual.
-- ============================================================
CREATE OR REPLACE FUNCTION public.collection_rate_for(
  p_account_id UUID,
  p_date DATE
)
RETURNS TABLE (rate NUMERIC, rate_date DATE, rate_source TEXT)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
    SELECT r.rate, r.rate_date, r.source
      FROM public.exchange_rates r
     WHERE r.account_id = p_account_id
       AND r.rate_date <= COALESCE(p_date, CURRENT_DATE)
     ORDER BY r.rate_date DESC, (r.source = 'bcv') DESC, r.created_at DESC
     LIMIT 1;

  IF NOT FOUND THEN
    RETURN QUERY
      SELECT r.rate, r.rate_date, r.source
        FROM public.exchange_rates r
       WHERE r.account_id = p_account_id
       ORDER BY r.rate_date DESC, (r.source = 'bcv') DESC, r.created_at DESC
       LIMIT 1;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.collection_rate_for(UUID, DATE) FROM PUBLIC;

-- ============================================================
-- 3. Enlace público: mostrar la tasa vigente
-- ============================================================
CREATE OR REPLACE FUNCTION public.collection_payment_link_public(p_token TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_link public.collection_payment_links;
  v_payload JSONB;
BEGIN
  SELECT l.* INTO v_link
    FROM public.collection_payment_links l
   WHERE l.token = btrim(p_token);

  IF v_link.id IS NULL THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'not_found');
  END IF;

  IF v_link.status = 'active' AND v_link.expires_at <= NOW() THEN
    UPDATE public.collection_payment_links
       SET status = 'expired'
     WHERE id = v_link.id;
    v_link.status := 'expired';
  END IF;

  IF v_link.status <> 'active' THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', v_link.status);
  END IF;

  SELECT jsonb_build_object(
    'ok', TRUE,
    'status', 'active',
    'expires_at', v_link.expires_at,
    'business_name', a.name,
    'debtor_name', d.name,
    'currency', 'USD',
    'link_amount', v_link.amount,
    'total_balance', COALESCE(balance.total, 0),
    'exchange_rate', fx.rate,
    'exchange_rate_date', fx.rate_date,
    'exchange_rate_source', fx.rate_source,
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
    ),
    'installments', COALESCE(balance.items, '[]'::jsonb)
  )
  INTO v_payload
  FROM public.accounts a
  JOIN public.collection_debtors d
    ON d.id = v_link.debtor_id
  LEFT JOIN public.collection_payment_settings ps
    ON ps.account_id = v_link.account_id
  LEFT JOIN LATERAL (
    SELECT r.rate, r.rate_date, r.rate_source
      FROM public.collection_rate_for(v_link.account_id, CURRENT_DATE) r
  ) fx ON TRUE
  LEFT JOIN LATERAL (
    SELECT
      SUM(i.total - i.paid_amount) AS total,
      jsonb_agg(
        jsonb_build_object(
          'number', i.number,
          'due_date', i.due_date,
          'balance', i.total - i.paid_amount,
          'status', i.status
        )
        ORDER BY i.due_date, i.number
      ) AS items
    FROM public.collection_installments i
    WHERE i.debtor_id = v_link.debtor_id
      AND i.status IN ('pending', 'partial')
      AND i.total > i.paid_amount
  ) balance ON TRUE
  WHERE a.id = v_link.account_id;

  RETURN COALESCE(v_payload, jsonb_build_object('ok', FALSE, 'reason', 'not_found'));
END;
$$;

-- ============================================================
-- 4. Reportar comprobante desde el enlace público
--
-- `p_amount` viene en `p_currency`. Para VES se busca la tasa del
-- servidor y se guarda el equivalente en USD; el deudor nunca envía
-- la tasa. La validación contra el saldo usa el monto convertido.
-- ============================================================
DROP FUNCTION IF EXISTS public.collection_receipt_submit(
  TEXT, NUMERIC, DATE, TEXT, TEXT, TEXT, TEXT, TEXT
);

CREATE OR REPLACE FUNCTION public.collection_receipt_submit(
  p_token TEXT,
  p_amount NUMERIC,
  p_paid_at DATE DEFAULT NULL,
  p_reference TEXT DEFAULT NULL,
  p_bank TEXT DEFAULT NULL,
  p_file_url TEXT DEFAULT NULL,
  p_mime_type TEXT DEFAULT NULL,
  p_notes TEXT DEFAULT NULL,
  p_currency TEXT DEFAULT 'USD'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_link public.collection_payment_links;
  v_total NUMERIC;
  v_paid_at DATE;
  v_receipt public.collection_receipts;
  v_currency TEXT;
  v_amount_usd NUMERIC;
  v_original NUMERIC;
  v_rate NUMERIC;
  v_rate_date DATE;
  v_rate_source TEXT;
BEGIN
  SELECT l.* INTO v_link
    FROM public.collection_payment_links l
   WHERE l.token = btrim(p_token);

  IF v_link.id IS NULL OR v_link.status <> 'active' THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'link_unavailable');
  END IF;
  IF v_link.expires_at <= NOW() THEN
    UPDATE public.collection_payment_links
       SET status = 'expired'
     WHERE id = v_link.id;
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'expired');
  END IF;

  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'El monto debe ser mayor que cero.' USING ERRCODE = '22023';
  END IF;
  IF btrim(COALESCE(p_reference, '')) = '' THEN
    RAISE EXCEPTION 'La referencia de la transferencia es obligatoria.'
      USING ERRCODE = '22023';
  END IF;

  v_paid_at := COALESCE(p_paid_at, CURRENT_DATE);
  IF v_paid_at < CURRENT_DATE - 90 OR v_paid_at > CURRENT_DATE + 1 THEN
    RAISE EXCEPTION 'La fecha del pago está fuera del rango permitido (últimos 90 días).'
      USING ERRCODE = '22023';
  END IF;

  v_currency := upper(btrim(COALESCE(p_currency, 'USD')));
  IF v_currency NOT IN ('USD', 'VES') THEN
    RAISE EXCEPTION 'La moneda debe ser USD o VES.' USING ERRCODE = '22023';
  END IF;

  IF v_currency = 'VES' THEN
    SELECT r.rate, r.rate_date, r.rate_source
      INTO v_rate, v_rate_date, v_rate_source
      FROM public.collection_rate_for(v_link.account_id, v_paid_at) r;

    IF v_rate IS NULL OR v_rate <= 0 THEN
      RAISE EXCEPTION 'No hay tasa de cambio registrada. Pídele a tu asesor que cargue la tasa del día.'
        USING ERRCODE = '22023';
    END IF;

    v_original := round(p_amount, 2);
    v_amount_usd := round(v_original / v_rate, 2);
  ELSE
    v_amount_usd := round(p_amount, 2);
    v_original := NULL;
    v_rate := NULL;
    v_rate_date := NULL;
    v_rate_source := NULL;
  END IF;

  IF v_amount_usd IS NULL OR v_amount_usd <= 0 THEN
    RAISE EXCEPTION 'El monto convertido debe ser mayor que cero.'
      USING ERRCODE = '22023';
  END IF;

  SELECT COALESCE(SUM(i.total - i.paid_amount), 0) INTO v_total
    FROM public.collection_installments i
   WHERE i.debtor_id = v_link.debtor_id
     AND i.status IN ('pending', 'partial')
     AND i.total > i.paid_amount;

  IF v_amount_usd > v_total + 0.01 THEN
    RAISE EXCEPTION 'El monto supera el saldo pendiente (%).', v_total
      USING ERRCODE = '22023';
  END IF;

  BEGIN
    INSERT INTO public.collection_receipts (
      account_id, debtor_id, payment_link_id, channel,
      amount, paid_at, reference, bank, file_url, mime_type, notes, status,
      currency, amount_original, exchange_rate, rate_date, rate_source
    )
    VALUES (
      v_link.account_id,
      v_link.debtor_id,
      v_link.id,
      'link',
      v_amount_usd,
      v_paid_at,
      LEFT(btrim(p_reference), 80),
      NULLIF(btrim(COALESCE(p_bank, '')), ''),
      NULLIF(btrim(COALESCE(p_file_url, '')), ''),
      NULLIF(btrim(COALESCE(p_mime_type, '')), ''),
      NULLIF(btrim(COALESCE(p_notes, '')), ''),
      'pending',
      v_currency,
      v_original,
      v_rate,
      v_rate_date,
      v_rate_source
    )
    RETURNING * INTO v_receipt;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'Ya existe un comprobante con esa referencia y monto.'
      USING ERRCODE = '23505';
  END;

  RETURN jsonb_build_object(
    'ok', TRUE,
    'receipt_id', v_receipt.id,
    'status', v_receipt.status,
    'amount_usd', v_receipt.amount,
    'currency', v_receipt.currency,
    'amount_original', v_receipt.amount_original,
    'exchange_rate', v_receipt.exchange_rate,
    'rate_date', v_receipt.rate_date
  );
END;
$$;

-- ============================================================
-- 5. Captura automática (OCR / agente)
--
-- Igual que el enlace público: el monto llega en su moneda original
-- y la función convierte con la tasa del negocio. Si es VES y no hay
-- tasa, devuelve `ok:false, reason:'no_rate'` para que el flujo deje
-- el mensaje al humano en vez de inventar un monto.
-- ============================================================
DROP FUNCTION IF EXISTS public.collection_receipt_capture(
  UUID, UUID, UUID, TEXT, TEXT, NUMERIC, DATE, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, JSONB
);

CREATE OR REPLACE FUNCTION public.collection_receipt_capture(
  p_account_id UUID,
  p_debtor_id UUID,
  p_conversation_id UUID DEFAULT NULL,
  p_source_message_id TEXT DEFAULT NULL,
  p_capture_source TEXT DEFAULT 'manual',
  p_amount NUMERIC DEFAULT NULL,
  p_paid_at DATE DEFAULT NULL,
  p_reference TEXT DEFAULT NULL,
  p_bank TEXT DEFAULT NULL,
  p_file_url TEXT DEFAULT NULL,
  p_mime_type TEXT DEFAULT NULL,
  p_notes TEXT DEFAULT NULL,
  p_confidence NUMERIC DEFAULT NULL,
  p_ocr_raw JSONB DEFAULT NULL,
  p_currency TEXT DEFAULT 'USD'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_source TEXT;
  v_existing public.collection_receipts;
  v_receipt public.collection_receipts;
  v_paid_at DATE;
  v_reference TEXT;
  v_currency TEXT;
  v_amount_usd NUMERIC;
  v_original NUMERIC;
  v_rate NUMERIC;
  v_rate_date DATE;
  v_rate_source TEXT;
BEGIN
  IF NOT (
    public.is_account_member(p_account_id, 'agent')
    OR auth.role() = 'service_role'
  ) THEN
    RAISE EXCEPTION 'No perteneces a este negocio.' USING ERRCODE = '42501';
  END IF;

  v_source := COALESCE(NULLIF(btrim(p_capture_source), ''), 'manual');
  IF v_source NOT IN ('agent', 'ocr', 'manual') THEN
    RAISE EXCEPTION 'Origen de captura inválido: %', v_source
      USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.collection_debtors d
     WHERE d.id = p_debtor_id
       AND d.account_id = p_account_id
  ) THEN
    RAISE EXCEPTION 'El deudor no pertenece a este negocio.' USING ERRCODE = 'P0002';
  END IF;

  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'El monto debe ser mayor que cero.' USING ERRCODE = '22023';
  END IF;

  v_paid_at := COALESCE(p_paid_at, CURRENT_DATE);
  IF v_paid_at < CURRENT_DATE - 90 OR v_paid_at > CURRENT_DATE + 1 THEN
    RAISE EXCEPTION 'La fecha del pago está fuera del rango permitido (últimos 90 días).'
      USING ERRCODE = '22023';
  END IF;

  v_currency := upper(btrim(COALESCE(p_currency, 'USD')));
  IF v_currency NOT IN ('USD', 'VES') THEN
    RAISE EXCEPTION 'La moneda debe ser USD o VES.' USING ERRCODE = '22023';
  END IF;

  v_reference := NULLIF(btrim(COALESCE(p_reference, '')), '');
  IF v_reference IS NOT NULL AND length(v_reference) > 80 THEN
    RAISE EXCEPTION 'La referencia no puede pasar de 80 caracteres.'
      USING ERRCODE = '22023';
  END IF;

  -- Idempotencia por mensaje: el webhook puede reintentar la entrega.
  IF p_source_message_id IS NOT NULL THEN
    SELECT r.* INTO v_existing
      FROM public.collection_receipts r
     WHERE r.account_id = p_account_id
       AND r.source_message_id = btrim(p_source_message_id)
     LIMIT 1;

    IF v_existing.id IS NOT NULL THEN
      RETURN jsonb_build_object(
        'ok', TRUE,
        'receipt_id', v_existing.id,
        'status', v_existing.status,
        'duplicate', TRUE
      );
    END IF;
  END IF;

  IF v_currency = 'VES' THEN
    SELECT r.rate, r.rate_date, r.rate_source
      INTO v_rate, v_rate_date, v_rate_source
      FROM public.collection_rate_for(p_account_id, v_paid_at) r;

    IF v_rate IS NULL OR v_rate <= 0 THEN
      RETURN jsonb_build_object('ok', FALSE, 'reason', 'no_rate');
    END IF;

    v_original := round(p_amount, 2);
    v_amount_usd := round(v_original / v_rate, 2);
  ELSE
    v_amount_usd := round(p_amount, 2);
    v_original := NULL;
    v_rate := NULL;
    v_rate_date := NULL;
    v_rate_source := NULL;
  END IF;

  IF v_amount_usd IS NULL OR v_amount_usd <= 0 THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'amount_too_small');
  END IF;

  BEGIN
    INSERT INTO public.collection_receipts (
      account_id, debtor_id, conversation_id, source_message_id,
      channel, capture_source, amount, paid_at, reference, bank,
      file_url, mime_type, notes, status, ocr_confidence, ocr_raw,
      captured_at, currency, amount_original, exchange_rate, rate_date,
      rate_source
    )
    VALUES (
      p_account_id,
      p_debtor_id,
      p_conversation_id,
      NULLIF(btrim(COALESCE(p_source_message_id, '')), ''),
      CASE WHEN v_source = 'manual' THEN 'manual' ELSE 'whatsapp' END,
      v_source,
      v_amount_usd,
      v_paid_at,
      v_reference,
      NULLIF(btrim(COALESCE(p_bank, '')), ''),
      NULLIF(btrim(COALESCE(p_file_url, '')), ''),
      NULLIF(btrim(COALESCE(p_mime_type, '')), ''),
      NULLIF(btrim(COALESCE(p_notes, '')), ''),
      'pending',
      CASE
        WHEN p_confidence IS NULL THEN NULL
        ELSE LEAST(GREATEST(p_confidence, 0), 1)
      END,
      p_ocr_raw,
      NOW(),
      v_currency,
      v_original,
      v_rate,
      v_rate_date,
      v_rate_source
    )
    RETURNING * INTO v_receipt;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'Ya existe un comprobante con esa referencia y monto.'
      USING ERRCODE = '23505';
  END;

  RETURN jsonb_build_object(
    'ok', TRUE,
    'receipt_id', v_receipt.id,
    'status', v_receipt.status,
    'duplicate', FALSE,
    'amount_usd', v_receipt.amount,
    'currency', v_receipt.currency,
    'amount_original', v_receipt.amount_original,
    'exchange_rate', v_receipt.exchange_rate,
    'rate_date', v_receipt.rate_date
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.collection_payment_link_public(TEXT)
  TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.collection_receipt_submit(
  TEXT, NUMERIC, DATE, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT
) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.collection_receipt_capture(
  UUID, UUID, UUID, TEXT, TEXT, NUMERIC, DATE, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, JSONB, TEXT
) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
