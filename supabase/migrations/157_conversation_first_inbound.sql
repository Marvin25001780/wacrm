-- ============================================================
-- 157_conversation_first_inbound.sql — primer entrante del hilo
--
-- La automatización `first_inbound_message` y el fan-out del
-- webchat usan `conversations.first_inbound_at` para reclamar una
-- sola vez el primer mensaje entrante de cada conversación. La
-- columna faltaba en producción, así que el widget de webchat
-- fallaba al abrir el hilo (`column ... does not exist`).
--
-- Idempotente: se puede re-ejecutar sin error.
-- ============================================================

ALTER TABLE public.conversations
  ADD COLUMN IF NOT EXISTS first_inbound_at timestamptz;

COMMENT ON COLUMN public.conversations.first_inbound_at IS
  'Marca de tiempo del primer mensaje entrante del cliente; la usa claimFirstInboundMessage para disparar first_inbound_message una sola vez.';
