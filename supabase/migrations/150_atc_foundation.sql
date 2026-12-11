-- ============================================================
-- 150_atc_foundation.sql — Base del módulo ATC y Soporte
--
-- Fase 0. Deja lista la bandeja omnicanal para WhatsApp y Webchat
-- sobre las conversaciones que ya existen (no crea un inbox paralelo).
--
-- Añade:
--   1. Estados ATC en `conversations`: abierto, en espera, escalado,
--      pospuesto y resuelto. "Resuelto" se guarda como `closed` para
--      no romper métricas ni el re-open automático; la interfaz lo
--      muestra con su nombre ATC.
--   2. Marcas de tiempo para medir tramos: primera respuesta humana,
--      escalamiento, posposición, reapertura y último cierre.
--   3. `atc_conversation_events`: bitácora append-only de cambios de
--      estado, asignación, primera respuesta humana y reapertura.
--   4. `atc_issue_codes`: catálogo de motivos/fallos por negocio.
--      La reincidencia usa `issue_code` y, mientras no se tipifique,
--      cae a `close_reason` para funcionar desde el primer día.
--   5. Cédula: índice de búsqueda en `contacts.document` y
--      `support_tickets.requester_document` para tickets manuales.
--   6. RPC `atc_conversation_context`: devuelve si el contacto
--      reabrió en menos de 48 h y si repite el mismo motivo entre
--      15 y 30 días.
--
-- Requiere 017, 047 y 051. La 149 es opcional: el `ALTER TABLE IF
-- EXISTS` de tickets no falla si aún no se aplicó. Idempotente.
-- ============================================================

-- ============================================================
-- 1. Conversaciones: estados y marcas de tiempo
-- ============================================================

ALTER TABLE public.conversations
  ADD COLUMN IF NOT EXISTS escalated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS snoozed_until TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS first_human_reply_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS reopened_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_closed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS reopen_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS issue_code TEXT;

COMMENT ON COLUMN public.conversations.escalated_at IS
  'Momento en que el hilo pasó a Escalado / Back-Office.';
COMMENT ON COLUMN public.conversations.snoozed_until IS
  'Hasta cuándo queda pospuesto el hilo (Pospuesto / Snooze).';
COMMENT ON COLUMN public.conversations.first_human_reply_at IS
  'Primera respuesta de un agente humano; excluye bot y automatizaciones.';
COMMENT ON COLUMN public.conversations.last_closed_at IS
  'Último cierre, conservado al reabrir para medir reaperturas <48 h.';
COMMENT ON COLUMN public.conversations.reopen_count IS
  'Veces que el hilo se reabrió después de un cierre.';
COMMENT ON COLUMN public.conversations.issue_code IS
  'Motivo/fallo tipificado. Si es NULL, la reincidencia usa close_reason.';

ALTER TABLE public.conversations
  DROP CONSTRAINT IF EXISTS conversations_status_check;
ALTER TABLE public.conversations
  ADD CONSTRAINT conversations_status_check
  CHECK (status IN ('open', 'pending', 'escalated', 'snoozed', 'closed'));

ALTER TABLE public.conversations
  DROP CONSTRAINT IF EXISTS conversations_issue_code_len;
ALTER TABLE public.conversations
  ADD CONSTRAINT conversations_issue_code_len
  CHECK (issue_code IS NULL OR char_length(issue_code) <= 80);

ALTER TABLE public.conversations
  DROP CONSTRAINT IF EXISTS conversations_reopen_count_check;
ALTER TABLE public.conversations
  ADD CONSTRAINT conversations_reopen_count_check
  CHECK (reopen_count >= 0);

CREATE INDEX IF NOT EXISTS idx_conversations_atc_board
  ON public.conversations(account_id, status, last_message_at DESC);
CREATE INDEX IF NOT EXISTS idx_conversations_atc_contact
  ON public.conversations(account_id, contact_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_conversations_atc_reopen
  ON public.conversations(account_id, reopened_at DESC)
  WHERE reopened_at IS NOT NULL;

-- Los hilos ya cerrados heredan su fecha de cierre para que la
-- reincidencia y las reaperturas funcionen desde el primer día.
-- Se desactiva `set_updated_at` mientras dura el backfill: la fecha de
-- última actividad es histórica y no debe saltar a NOW().
ALTER TABLE public.conversations DISABLE TRIGGER set_updated_at;
UPDATE public.conversations
   SET last_closed_at = COALESCE(closed_at, updated_at, created_at)
 WHERE status = 'closed'
   AND last_closed_at IS NULL;
ALTER TABLE public.conversations ENABLE TRIGGER set_updated_at;

-- ============================================================
-- 2. Cédula visible para el agente
--
-- No se enmascara: la operación la necesita para validar pagos.
-- `contacts.document` ya existe (049); se indexa para buscarla.
-- ============================================================

CREATE INDEX IF NOT EXISTS idx_contacts_document
  ON public.contacts(account_id, document)
  WHERE document IS NOT NULL;

ALTER TABLE IF EXISTS public.support_tickets
  ADD COLUMN IF NOT EXISTS requester_document TEXT;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM information_schema.tables
     WHERE table_schema = 'public'
       AND table_name = 'support_tickets'
  ) THEN
    COMMENT ON COLUMN public.support_tickets.requester_document IS
      'Cédula del solicitante en tickets manuales (sin contacto vinculado).';
  END IF;
END $$;

-- ============================================================
-- 3. Catálogo de motivos / fallos
-- ============================================================

CREATE TABLE IF NOT EXISTS public.atc_issue_codes (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  code TEXT NOT NULL CHECK (char_length(btrim(code)) BETWEEN 2 AND 40),
  label TEXT NOT NULL CHECK (char_length(btrim(label)) BETWEEN 2 AND 120),
  description TEXT CHECK (
    description IS NULL OR char_length(description) <= 500
  ),
  active BOOLEAN NOT NULL DEFAULT true,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL DEFAULT auth.uid(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (account_id, code)
);

COMMENT ON TABLE public.atc_issue_codes IS
  'Catálogo cerrado de motivos/fallos para tipificar y medir reincidencia.';

CREATE INDEX IF NOT EXISTS idx_atc_issue_codes_account
  ON public.atc_issue_codes(account_id, active, label);

ALTER TABLE public.atc_issue_codes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS atc_issue_codes_select ON public.atc_issue_codes;
DROP POLICY IF EXISTS atc_issue_codes_insert ON public.atc_issue_codes;
DROP POLICY IF EXISTS atc_issue_codes_update ON public.atc_issue_codes;
DROP POLICY IF EXISTS atc_issue_codes_delete ON public.atc_issue_codes;

CREATE POLICY atc_issue_codes_select ON public.atc_issue_codes
  FOR SELECT USING (is_account_member(account_id));
CREATE POLICY atc_issue_codes_insert ON public.atc_issue_codes
  FOR INSERT WITH CHECK (is_account_member(account_id, 'admin'));
CREATE POLICY atc_issue_codes_update ON public.atc_issue_codes
  FOR UPDATE USING (is_account_member(account_id, 'admin'))
  WITH CHECK (is_account_member(account_id, 'admin'));
CREATE POLICY atc_issue_codes_delete ON public.atc_issue_codes
  FOR DELETE USING (is_account_member(account_id, 'admin'));

DROP TRIGGER IF EXISTS set_updated_at ON public.atc_issue_codes;
CREATE TRIGGER set_updated_at
  BEFORE UPDATE ON public.atc_issue_codes
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- ============================================================
-- 4. Bitácora de eventos de la conversación
-- ============================================================

CREATE TABLE IF NOT EXISTS public.atc_conversation_events (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  conversation_id UUID NOT NULL
    REFERENCES public.conversations(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL CHECK (event_type IN (
    'created',
    'status_changed',
    'assigned',
    'first_human_reply',
    'reopened',
    'closed',
    'escalated',
    'snoozed',
    'issue_code_changed'
  )),
  actor_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  from_status TEXT,
  to_status TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE public.atc_conversation_events IS
  'Bitácora append-only para calcular FRT, escalamientos y reaperturas.';

CREATE INDEX IF NOT EXISTS idx_atc_events_conversation
  ON public.atc_conversation_events(conversation_id, created_at);
CREATE INDEX IF NOT EXISTS idx_atc_events_account_type
  ON public.atc_conversation_events(account_id, event_type, created_at DESC);

ALTER TABLE public.atc_conversation_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS atc_events_select ON public.atc_conversation_events;
DROP POLICY IF EXISTS atc_events_insert ON public.atc_conversation_events;

CREATE POLICY atc_events_select ON public.atc_conversation_events
  FOR SELECT USING (is_account_member(account_id));
CREATE POLICY atc_events_insert ON public.atc_conversation_events
  FOR INSERT WITH CHECK (is_account_member(account_id, 'agent'));

-- ============================================================
-- 5. Sellado de estados y eventos
-- ============================================================

-- BEFORE UPDATE: mantiene las marcas de tiempo. Corre antes del
-- trigger 051 (`track_closed_at`) porque los triggers BEFORE se
-- ejecutan por orden alfabético: aquí todavía se puede leer
-- `OLD.closed_at`, que 051 limpia al reabrir.
CREATE OR REPLACE FUNCTION public.atc_conversation_stamp()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NEW.status = 'escalated' THEN
      NEW.escalated_at := COALESCE(NEW.escalated_at, NOW());
      NEW.snoozed_until := NULL;
    ELSIF NEW.status = 'snoozed' THEN
      NEW.snoozed_until := COALESCE(NEW.snoozed_until, NOW() + INTERVAL '24 hours');
    ELSIF NEW.status IN ('open', 'pending') THEN
      NEW.snoozed_until := NULL;
      NEW.escalated_at := NULL;
      IF OLD.status = 'closed' THEN
        NEW.reopened_at := NOW();
        NEW.reopen_count := COALESCE(OLD.reopen_count, 0) + 1;
        NEW.last_closed_at := COALESCE(
          OLD.closed_at,
          OLD.last_closed_at,
          OLD.updated_at,
          NOW()
        );
      END IF;
    END IF;

    IF NEW.status = 'closed' AND OLD.status IS DISTINCT FROM 'closed' THEN
      NEW.last_closed_at := NOW();
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS atc_conversation_stamp ON public.conversations;
CREATE TRIGGER atc_conversation_stamp
  BEFORE UPDATE ON public.conversations
  FOR EACH ROW EXECUTE FUNCTION public.atc_conversation_stamp();

-- AFTER INSERT: hilo creado.
CREATE OR REPLACE FUNCTION public.atc_conversation_created()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.atc_conversation_events (
    account_id, conversation_id, event_type, actor_id, to_status
  ) VALUES (
    NEW.account_id, NEW.id, 'created', auth.uid(), NEW.status
  );
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS atc_conversation_created ON public.conversations;
CREATE TRIGGER atc_conversation_created
  AFTER INSERT ON public.conversations
  FOR EACH ROW EXECUTE FUNCTION public.atc_conversation_created();

-- AFTER UPDATE: deja rastro de cada cambio relevante.
CREATE OR REPLACE FUNCTION public.atc_conversation_events_log()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    INSERT INTO public.atc_conversation_events (
      account_id, conversation_id, event_type, actor_id,
      from_status, to_status
    ) VALUES (
      NEW.account_id, NEW.id,
      CASE
        WHEN NEW.status = 'escalated' THEN 'escalated'
        WHEN NEW.status = 'snoozed' THEN 'snoozed'
        WHEN NEW.status = 'closed' THEN 'closed'
        WHEN NEW.status IN ('open', 'pending')
          AND OLD.status = 'closed' THEN 'reopened'
        ELSE 'status_changed'
      END,
      auth.uid(), OLD.status, NEW.status
    );
  END IF;

  IF NEW.assigned_agent_id IS DISTINCT FROM OLD.assigned_agent_id THEN
    INSERT INTO public.atc_conversation_events (
      account_id, conversation_id, event_type, actor_id, metadata
    ) VALUES (
      NEW.account_id, NEW.id, 'assigned', auth.uid(),
      jsonb_build_object(
        'from', OLD.assigned_agent_id,
        'to', NEW.assigned_agent_id
      )
    );
  END IF;

  IF NEW.issue_code IS DISTINCT FROM OLD.issue_code THEN
    INSERT INTO public.atc_conversation_events (
      account_id, conversation_id, event_type, actor_id, metadata
    ) VALUES (
      NEW.account_id, NEW.id, 'issue_code_changed', auth.uid(),
      jsonb_build_object('from', OLD.issue_code, 'to', NEW.issue_code)
    );
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS atc_conversation_events_log ON public.conversations;
CREATE TRIGGER atc_conversation_events_log
  AFTER UPDATE ON public.conversations
  FOR EACH ROW EXECUTE FUNCTION public.atc_conversation_events_log();

-- Primera respuesta humana. Se excluye el bot y las automatizaciones
-- (sender_id NULL); solo cuenta un mensaje enviado por un usuario real.
CREATE OR REPLACE FUNCTION public.atc_first_human_reply()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_account_id UUID;
  v_first_at TIMESTAMPTZ;
BEGIN
  IF NEW.sender_type <> 'agent' OR NEW.sender_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT account_id, first_human_reply_at
    INTO v_account_id, v_first_at
    FROM public.conversations
   WHERE id = NEW.conversation_id
   FOR UPDATE;

  IF v_account_id IS NULL THEN
    RETURN NEW;
  END IF;

  IF v_first_at IS NULL THEN
    UPDATE public.conversations
       SET first_human_reply_at = NEW.created_at
     WHERE id = NEW.conversation_id;

    INSERT INTO public.atc_conversation_events (
      account_id, conversation_id, event_type, actor_id, metadata
    ) VALUES (
      v_account_id, NEW.conversation_id, 'first_human_reply', NEW.sender_id,
      jsonb_build_object('message_id', NEW.id)
    );
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS atc_first_human_reply ON public.messages;
CREATE TRIGGER atc_first_human_reply
  AFTER INSERT ON public.messages
  FOR EACH ROW EXECUTE FUNCTION public.atc_first_human_reply();

-- ============================================================
-- 6. Contexto ATC: reapertura y reincidencia
-- ============================================================

CREATE OR REPLACE FUNCTION public.atc_conversation_context(
  p_conversation_id UUID
)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  WITH base AS (
    SELECT
      b.id,
      b.contact_id,
      b.channel,
      b.reopen_count,
      b.reopened_at,
      ct.document,
      COALESCE(
        b.issue_code,
        b.close_reason,
        (
          SELECT COALESCE(c2.issue_code, c2.close_reason)
            FROM public.conversations c2
           WHERE c2.contact_id = b.contact_id
             AND c2.id <> b.id
             AND c2.status = 'closed'
           ORDER BY COALESCE(c2.closed_at, c2.updated_at) DESC
           LIMIT 1
        )
      ) AS issue
    FROM public.conversations b
    LEFT JOIN public.contacts ct ON ct.id = b.contact_id
    WHERE b.id = p_conversation_id
  )
  SELECT jsonb_build_object(
    'contact_id', base.contact_id,
    'channel', base.channel,
    'document', base.document,
    'issue', base.issue,
    'reopen_count', base.reopen_count,
    'previous_closed_at', (
      SELECT MAX(c.last_closed_at)
        FROM public.conversations c
       WHERE c.contact_id = base.contact_id
         AND c.id <> base.id
         AND c.last_closed_at IS NOT NULL
    ),
    'reopened_48h', (
      (base.reopened_at IS NOT NULL
        AND base.reopened_at >= NOW() - INTERVAL '48 hours')
      OR EXISTS (
        SELECT 1
          FROM public.conversations c
         WHERE c.contact_id = base.contact_id
           AND c.id <> base.id
           AND c.last_closed_at >= NOW() - INTERVAL '48 hours'
      )
    ),
    'recurrent_15_30d', EXISTS (
      SELECT 1
        FROM public.conversations c
       WHERE c.contact_id = base.contact_id
         AND c.id <> base.id
         AND base.issue IS NOT NULL
         AND COALESCE(c.issue_code, c.close_reason) = base.issue
         AND c.status = 'closed'
         AND COALESCE(c.closed_at, c.updated_at)
             BETWEEN NOW() - INTERVAL '30 days'
                 AND NOW() - INTERVAL '15 days'
    ),
    'same_issue_closed', (
      SELECT COUNT(*)
        FROM public.conversations c
       WHERE c.contact_id = base.contact_id
         AND c.id <> base.id
         AND base.issue IS NOT NULL
         AND COALESCE(c.issue_code, c.close_reason) = base.issue
         AND c.status = 'closed'
         AND COALESCE(c.closed_at, c.updated_at)
             >= NOW() - INTERVAL '30 days'
    )
  )
  FROM base;
$$;

COMMENT ON FUNCTION public.atc_conversation_context(UUID) IS
  'Contexto ATC de un hilo: cédula, reapertura <48 h y reincidencia 15-30 días.';

-- ============================================================
-- 7. Permisos
-- ============================================================

GRANT SELECT, INSERT, UPDATE, DELETE ON public.atc_issue_codes TO authenticated;
GRANT SELECT, INSERT ON public.atc_conversation_events TO authenticated;
GRANT ALL ON public.atc_issue_codes, public.atc_conversation_events TO service_role;

GRANT EXECUTE ON FUNCTION public.atc_conversation_context(UUID)
  TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
