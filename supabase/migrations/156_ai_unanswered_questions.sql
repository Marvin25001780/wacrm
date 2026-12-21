-- ============================================================
-- 156_ai_unanswered_questions.sql — Preguntas sin respuesta
--
-- Guarda el último mensaje del cliente en los hilos donde la IA
-- (Sofía o el prompt global) decidió derivar a un asesor en vez de
-- responder. Sirve para revisar huecos de conocimiento y convertirlos
-- en Q&A o artículos de la base de conocimiento.
--
-- Reglas:
--   - El motor (`auto-reply.ts`) registra una fila por handoff usando
--     el service role; antes de insertar comprueba que no haya una
--     pendiente con la misma pregunta en el mismo hilo.
--   - `question` es el último mensaje del cliente (texto, máx. 2000).
--   - `status`: pending | resolved | ignored. La API de Ajustes marca
--     resolved/ignored y guarda resolved_at / resolved_by.
--   - `channel`, `agent_id` y `agent_name` son contexto de solo
--     lectura para la lista.
--
-- RLS: los miembros de la cuenta pueden leer; solo admin+ puede
-- actualizar o borrar. No hay policy de INSERT: solo el service role
-- (el motor de IA) escribe.
--
-- Idempotente: se puede re-ejecutar sin error.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.ai_unanswered_questions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id      uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  conversation_id uuid REFERENCES public.conversations(id) ON DELETE SET NULL,
  contact_id      uuid REFERENCES public.contacts(id) ON DELETE SET NULL,
  agent_id        uuid REFERENCES public.ai_agents(id) ON DELETE SET NULL,
  agent_name      text,
  channel         text,
  question        text NOT NULL,
  reason          text NOT NULL DEFAULT 'handoff',
  status          text NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending', 'resolved', 'ignored')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  resolved_at     timestamptz,
  resolved_by     uuid REFERENCES auth.users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_unanswered_account_status
  ON public.ai_unanswered_questions (account_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_ai_unanswered_conversation
  ON public.ai_unanswered_questions (conversation_id, status);

ALTER TABLE public.ai_unanswered_questions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ai_unanswered_questions_select ON public.ai_unanswered_questions;
CREATE POLICY ai_unanswered_questions_select ON public.ai_unanswered_questions
  FOR SELECT
  USING (is_account_member(account_id));

DROP POLICY IF EXISTS ai_unanswered_questions_update ON public.ai_unanswered_questions;
CREATE POLICY ai_unanswered_questions_update ON public.ai_unanswered_questions
  FOR UPDATE
  USING (is_account_member(account_id, 'admin'))
  WITH CHECK (is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS ai_unanswered_questions_delete ON public.ai_unanswered_questions;
CREATE POLICY ai_unanswered_questions_delete ON public.ai_unanswered_questions
  FOR DELETE
  USING (is_account_member(account_id, 'admin'));

COMMENT ON TABLE public.ai_unanswered_questions IS
  'Mensajes del cliente en los que la IA decidio derivar a un asesor (candidatos a conocimiento/Q&A).';
