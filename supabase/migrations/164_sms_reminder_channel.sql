-- ============================================================
-- 164_sms_reminder_channel.sql — SMS como canal de recordatorios
--
-- Agrega el canal SMS a los recordatorios preventivos por cuota:
--   * `collection_reminder_settings.sms_enabled` + `sms_text`
--   * `collection_reminder_log.channel` acepta 'sms'
--   * `collection_reminder_candidates` devuelve `sms_sent`
--   * `collection_reminder_claim` acepta 'sms'
--
-- El envío real usa el gateway SMS configurado por el negocio
-- (SMS Gateway for Android o TextBee). Sin gateway configurado, la
-- UI/API impide activar el canal.
--
-- Idempotente — seguro de ejecutar varias veces.
-- ============================================================

ALTER TABLE public.collection_reminder_settings
  ADD COLUMN IF NOT EXISTS sms_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS sms_text TEXT NOT NULL DEFAULT 'Hola {{deudor}}, le recordamos su cuota {{cuota}} de {{negocio}} por {{monto}} que vence el {{vencimiento}}. {{estado}}';

ALTER TABLE public.collection_reminder_log
  DROP CONSTRAINT IF EXISTS collection_reminder_log_channel_check;

ALTER TABLE public.collection_reminder_log
  ADD CONSTRAINT collection_reminder_log_channel_check
  CHECK (channel IN ('whatsapp', 'email', 'sms'));

-- ------------------------------------------------------------
-- Candidatos: mismos datos + sms_sent (cambia el tipo de retorno,
-- por eso se elimina antes de crear).
-- ------------------------------------------------------------
DROP FUNCTION IF EXISTS public.collection_reminder_candidates(UUID, DATE, INTEGER);

CREATE FUNCTION public.collection_reminder_candidates(
  p_account_id UUID,
  p_date DATE DEFAULT NULL,
  p_limit INTEGER DEFAULT 200
)
RETURNS TABLE (
  installment_id UUID,
  credit_id UUID,
  debtor_id UUID,
  debtor_name TEXT,
  phone TEXT,
  email TEXT,
  installment_number INTEGER,
  due_date DATE,
  days_delta INTEGER,
  kind TEXT,
  balance NUMERIC,
  currency TEXT,
  business_name TEXT,
  whatsapp_sent BOOLEAN,
  email_sent BOOLEAN,
  sms_sent BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_settings public.collection_reminder_settings;
  v_timezone TEXT;
  v_today DATE;
  v_limit INTEGER;
BEGIN
  IF NOT (
    public.is_account_member(p_account_id, 'agent')
    OR auth.role() = 'service_role'
  ) THEN
    RAISE EXCEPTION 'No perteneces a este negocio.'
      USING ERRCODE = '42501';
  END IF;

  SELECT s.* INTO v_settings
    FROM public.collection_reminder_settings s
   WHERE s.account_id = p_account_id;

  IF v_settings.account_id IS NULL OR NOT v_settings.enabled THEN
    RETURN;
  END IF;

  SELECT COALESCE(cs.timezone, 'America/Caracas') INTO v_timezone
    FROM public.collection_settings cs
   WHERE cs.account_id = p_account_id;
  v_timezone := COALESCE(v_timezone, 'America/Caracas');

  v_today := COALESCE(p_date, (NOW() AT TIME ZONE v_timezone)::DATE);
  v_limit := LEAST(GREATEST(COALESCE(p_limit, 200), 1), 1000);

  RETURN QUERY
  WITH base AS (
    SELECT
      i.id AS installment_id,
      i.credit_id,
      d.id AS debtor_id,
      COALESCE(NULLIF(btrim(d.name), ''), 'Deudor') AS debtor_name,
      NULLIF(
        btrim(
          COALESCE(NULLIF(btrim(d.phone_primary), ''), d.phone_secondary)
        ),
        ''
      ) AS phone,
      NULLIF(btrim(d.email), '') AS email,
      i.number AS installment_number,
      i.due_date,
      (i.due_date - v_today) AS days_delta,
      CASE
        WHEN i.due_date = v_today + v_settings.days_before THEN 'before_due'
        WHEN i.due_date = v_today THEN 'on_due'
        WHEN i.due_date = v_today - v_settings.days_after THEN 'after_due'
      END AS kind,
      GREATEST(i.total - i.paid_amount, 0) AS balance,
      c.currency,
      a.name AS business_name
    FROM public.collection_installments i
    JOIN public.collection_credits c
      ON c.id = i.credit_id
     AND c.status = 'active'
    JOIN public.collection_debtors d
      ON d.id = i.debtor_id
    JOIN public.accounts a
      ON a.id = i.account_id
   WHERE i.account_id = p_account_id
     AND i.status IN ('pending', 'partial')
     AND i.total > i.paid_amount
     AND d.status NOT IN ('pagado', 'ilocalizable', 'juridico')
     AND (
       v_settings.whatsapp_enabled
       OR v_settings.email_enabled
       OR v_settings.sms_enabled
     )
     AND (
       i.due_date = v_today + v_settings.days_before
       OR i.due_date = v_today
       OR i.due_date = v_today - v_settings.days_after
     )
  )
  SELECT
    b.installment_id,
    b.credit_id,
    b.debtor_id,
    b.debtor_name,
    b.phone,
    b.email,
    b.installment_number,
    b.due_date,
    b.days_delta,
    b.kind,
    b.balance,
    b.currency,
    b.business_name,
    EXISTS (
      SELECT 1 FROM public.collection_reminder_log l
       WHERE l.installment_id = b.installment_id
         AND l.kind = b.kind
         AND l.channel = 'whatsapp'
         AND l.status = 'sent'
    ) AS whatsapp_sent,
    EXISTS (
      SELECT 1 FROM public.collection_reminder_log l
       WHERE l.installment_id = b.installment_id
         AND l.kind = b.kind
         AND l.channel = 'email'
         AND l.status = 'sent'
    ) AS email_sent,
    EXISTS (
      SELECT 1 FROM public.collection_reminder_log l
       WHERE l.installment_id = b.installment_id
         AND l.kind = b.kind
         AND l.channel = 'sms'
         AND l.status = 'sent'
    ) AS sms_sent
  FROM base b
  WHERE b.kind IS NOT NULL
  ORDER BY b.due_date ASC, b.balance DESC
  LIMIT v_limit;
END;
$$;

-- ------------------------------------------------------------
-- Reserva atómica: ahora acepta también 'sms'.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.collection_reminder_claim(
  p_account_id UUID,
  p_installment_id UUID,
  p_kind TEXT,
  p_channel TEXT,
  p_amount NUMERIC DEFAULT NULL,
  p_due_date DATE DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id UUID;
BEGIN
  IF NOT (
    public.is_account_member(p_account_id, 'agent')
    OR auth.role() = 'service_role'
  ) THEN
    RAISE EXCEPTION 'No perteneces a este negocio.'
      USING ERRCODE = '42501';
  END IF;

  IF p_kind NOT IN ('before_due', 'on_due', 'after_due') THEN
    RAISE EXCEPTION 'Peldaño inválido: %', p_kind USING ERRCODE = '22023';
  END IF;
  IF p_channel NOT IN ('whatsapp', 'email', 'sms') THEN
    RAISE EXCEPTION 'Canal inválido: %', p_channel USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.collection_reminder_log (
    account_id, installment_id, debtor_id, kind, channel,
    status, attempts, amount, due_date
  )
  SELECT
    p_account_id, i.id, i.debtor_id, p_kind, p_channel,
    'sending', 1, p_amount, p_due_date
  FROM public.collection_installments i
  WHERE i.id = p_installment_id
    AND i.account_id = p_account_id
  ON CONFLICT (installment_id, kind, channel) DO UPDATE
    SET status = 'sending',
        attempts = public.collection_reminder_log.attempts + 1,
        error = NULL,
        amount = COALESCE(EXCLUDED.amount, public.collection_reminder_log.amount),
        due_date = COALESCE(EXCLUDED.due_date, public.collection_reminder_log.due_date),
        updated_at = NOW()
    WHERE public.collection_reminder_log.status <> 'sent'
      AND (
        public.collection_reminder_log.status <> 'sending'
        OR public.collection_reminder_log.updated_at < NOW() - INTERVAL '15 minutes'
      )
  RETURNING id INTO v_id;

  RETURN v_id IS NOT NULL;
END;
$$;

GRANT EXECUTE ON FUNCTION public.collection_reminder_candidates(UUID, DATE, INTEGER) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.collection_reminder_claim(UUID, UUID, TEXT, TEXT, NUMERIC, DATE) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.collection_reminder_finish(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT) TO authenticated, service_role;
