-- ============================================================
-- 154_ai_handoff_notification.sql
--
-- Agrega el tipo de notificacion `ai_handoff`: aviso interno cuando
-- Sofia (o el asistente de IA de la cuenta) pasa la conversacion a un
-- humano. El motor de auto-respuesta crea una fila por cada
-- owner/admin/agente de la cuenta, con el contacto, el canal y el
-- ultimo mensaje del cliente.
--
-- El aviso se marca como leido cuando el usuario lo abre desde
-- Notificaciones (mismo flujo que conversation_assigned).
--
-- Idempotente: se puede re-ejecutar sin error.
-- ============================================================

ALTER TABLE public.notifications
  DROP CONSTRAINT IF EXISTS notifications_type_check;

ALTER TABLE public.notifications
  ADD CONSTRAINT notifications_type_check
  CHECK (type IN ('conversation_assigned', 'collection_call_booked', 'ai_handoff'));

-- Chequeo rapido de duplicados: avisos de handoff sin leer por hilo.
CREATE INDEX IF NOT EXISTS idx_notifications_ai_handoff_unread
  ON public.notifications(conversation_id)
  WHERE type = 'ai_handoff' AND read_at IS NULL;
