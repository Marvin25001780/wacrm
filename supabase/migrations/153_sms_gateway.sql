-- ============================================================
-- 153_sms_gateway.sql — SMS Gateway for Android (capcom6)
--
-- Adds the open-source SMS Gateway for Android as the primary SMS
-- provider while keeping TextBee as a per-account legacy provider.
--
-- New columns (all nullable so existing TextBee rows stay valid):
--   provider       'textbee' (legacy default) | 'smsgate'
--   base_url       API base URL, e.g. https://api.sms-gate.app/3rdparty/v1
--   username       Basic Auth username configured in the Android app
--   password       AES-256-GCM encrypted Basic Auth password
--   webhook_secret AES-256-GCM encrypted webhook Signing Key
--
-- `device_id` and `api_key` become nullable because TextBee needs
-- `api_key` while SMS Gateway needs `password` / `webhook_secret`.
-- `device_id` is still required for both providers (SMS Gateway uses it
-- to route incoming webhooks to the right account).
--
-- RLS policies and the updated_at trigger from 030 remain unchanged.
-- Idempotent — safe to run multiple times.
-- ============================================================

ALTER TABLE sms_config
  ALTER COLUMN device_id DROP NOT NULL,
  ALTER COLUMN api_key DROP NOT NULL;

ALTER TABLE sms_config
  ADD COLUMN IF NOT EXISTS provider text NOT NULL DEFAULT 'textbee',
  ADD COLUMN IF NOT EXISTS base_url text,
  ADD COLUMN IF NOT EXISTS username text,
  ADD COLUMN IF NOT EXISTS password text,
  ADD COLUMN IF NOT EXISTS webhook_secret text;

COMMENT ON COLUMN sms_config.provider IS 'SMS provider: textbee (legacy) or smsgate (SMS Gateway for Android)';
COMMENT ON COLUMN sms_config.api_key IS 'AES-256-GCM encrypted TextBee API key (legacy provider only)';
COMMENT ON COLUMN sms_config.base_url IS 'SMS Gateway for Android API base URL (e.g. https://api.sms-gate.app/3rdparty/v1)';
COMMENT ON COLUMN sms_config.username IS 'SMS Gateway for Android Basic Auth username';
COMMENT ON COLUMN sms_config.password IS 'AES-256-GCM encrypted SMS Gateway for Android Basic Auth password';
COMMENT ON COLUMN sms_config.webhook_secret IS 'AES-256-GCM encrypted SMS Gateway for Android webhook Signing Key';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'sms_config_provider_check'
      AND conrelid = 'public.sms_config'::regclass
  ) THEN
    ALTER TABLE sms_config
      ADD CONSTRAINT sms_config_provider_check
      CHECK (provider IN ('textbee', 'smsgate'));
  END IF;
END;
$$;
