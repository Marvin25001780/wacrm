-- ============================================================
-- 151_atc_queues.sql — Colas, formularios y escalamiento
--
-- Fase 1 de ATC y Soporte. Construye sobre la 150:
--
--   1. `atc_queues`: N1, Validación de pagos, N2 y Calidad/QA.
--      Cada cola puede apoyarse en un grupo de usuarios existente
--      (`user_groups`) para resolver sus agentes y reglas.
--   2. `atc_escalation_forms`: formulario obligatorio por cola,
--      definido como una lista JSONB de campos. La validación real
--      vive en la RPC, no solo en la pantalla.
--   3. `atc_escalations`: traspaso de una conversación o ticket a
--      otra cola, con aceptación y rebote (devolución con motivo).
--   4. RPC `atc_escalate_conversation`: valida formulario, evita
--      escalamientos duplicados y marca el hilo como Escalado.
--   5. RPC `atc_accept_escalation` y `atc_return_escalation`:
--      aceptar o devolver el caso, dejando rastro del rebote.
--   6. Siembra las cuatro colas y sus formularios por defecto en
--      las cuentas existentes.
--
-- Requiere 149 (tickets), 150 (estados ATC) y 055 (grupos).
-- Idempotente.
-- ============================================================

-- ============================================================
-- 1. Colas
-- ============================================================

CREATE TABLE IF NOT EXISTS public.atc_queues (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  code TEXT NOT NULL CHECK (char_length(btrim(code)) BETWEEN 2 AND 40),
  name TEXT NOT NULL CHECK (char_length(btrim(name)) BETWEEN 2 AND 120),
  description TEXT CHECK (
    description IS NULL OR char_length(description) <= 500
  ),
  kind TEXT NOT NULL DEFAULT 'other' CHECK (
    kind IN ('n1', 'payments', 'n2', 'qa', 'supervision', 'other')
  ),
  color TEXT NOT NULL DEFAULT '#0ea5e9',
  -- Grupo de usuarios que atiende la cola. NULL = toda la cuenta.
  group_id UUID REFERENCES public.user_groups(id) ON DELETE SET NULL,
  active BOOLEAN NOT NULL DEFAULT true,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (account_id, code),
  -- Necesario para las FK compuestas del escalamiento.
  CONSTRAINT atc_queues_id_account_key UNIQUE (id, account_id)
);

COMMENT ON TABLE public.atc_queues IS
  'Colas de atención ATC: N1, pagos, N2, QA y supervisión.';

CREATE INDEX IF NOT EXISTS idx_atc_queues_account
  ON public.atc_queues(account_id, active, sort_order);
CREATE INDEX IF NOT EXISTS idx_atc_queues_group
  ON public.atc_queues(group_id)
  WHERE group_id IS NOT NULL;

ALTER TABLE public.atc_queues ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS atc_queues_select ON public.atc_queues;
DROP POLICY IF EXISTS atc_queues_insert ON public.atc_queues;
DROP POLICY IF EXISTS atc_queues_update ON public.atc_queues;
DROP POLICY IF EXISTS atc_queues_delete ON public.atc_queues;

CREATE POLICY atc_queues_select ON public.atc_queues
  FOR SELECT USING (is_account_member(account_id));
CREATE POLICY atc_queues_insert ON public.atc_queues
  FOR INSERT WITH CHECK (is_account_member(account_id, 'admin'));
CREATE POLICY atc_queues_update ON public.atc_queues
  FOR UPDATE USING (is_account_member(account_id, 'admin'))
  WITH CHECK (is_account_member(account_id, 'admin'));
CREATE POLICY atc_queues_delete ON public.atc_queues
  FOR DELETE USING (is_account_member(account_id, 'admin'));

DROP TRIGGER IF EXISTS set_updated_at ON public.atc_queues;
CREATE TRIGGER set_updated_at
  BEFORE UPDATE ON public.atc_queues
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- El grupo debe ser del mismo negocio. La FK simple ya existe en la
-- tabla; este disparador impide apuntar al grupo de otra cuenta (una
-- FK compuesta con ON DELETE SET NULL no sirve: intentaría vaciar
-- `account_id`, que es NOT NULL).
CREATE OR REPLACE FUNCTION public.atc_queue_group_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.group_id IS NULL THEN
    RETURN NEW;
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM public.user_groups g
     WHERE g.id = NEW.group_id
       AND g.account_id = NEW.account_id
  ) THEN
    RAISE EXCEPTION 'El grupo de la cola debe pertenecer al mismo negocio.'
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS atc_queue_group_guard ON public.atc_queues;
CREATE TRIGGER atc_queue_group_guard
  BEFORE INSERT OR UPDATE OF group_id, account_id ON public.atc_queues
  FOR EACH ROW EXECUTE FUNCTION public.atc_queue_group_guard();

-- ============================================================
-- 2. Formularios de escalamiento
-- ============================================================

CREATE TABLE IF NOT EXISTS public.atc_escalation_forms (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  queue_id UUID NOT NULL,
  name TEXT NOT NULL CHECK (char_length(btrim(name)) BETWEEN 2 AND 120),
  instructions TEXT CHECK (
    instructions IS NULL OR char_length(instructions) <= 1000
  ),
  -- [{ key, label, type, required, options? }]
  fields JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (
    jsonb_typeof(fields) = 'array'
  ),
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (queue_id),
  CONSTRAINT atc_escalation_forms_queue_account_fkey
    FOREIGN KEY (queue_id, account_id)
    REFERENCES public.atc_queues(id, account_id)
    ON DELETE CASCADE
);

COMMENT ON TABLE public.atc_escalation_forms IS
  'Campos obligatorios que se exigen al escalar hacia una cola.';

CREATE INDEX IF NOT EXISTS idx_atc_escalation_forms_account
  ON public.atc_escalation_forms(account_id, active);

ALTER TABLE public.atc_escalation_forms ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS atc_escalation_forms_select ON public.atc_escalation_forms;
DROP POLICY IF EXISTS atc_escalation_forms_insert ON public.atc_escalation_forms;
DROP POLICY IF EXISTS atc_escalation_forms_update ON public.atc_escalation_forms;
DROP POLICY IF EXISTS atc_escalation_forms_delete ON public.atc_escalation_forms;

CREATE POLICY atc_escalation_forms_select ON public.atc_escalation_forms
  FOR SELECT USING (is_account_member(account_id));
CREATE POLICY atc_escalation_forms_insert ON public.atc_escalation_forms
  FOR INSERT WITH CHECK (is_account_member(account_id, 'admin'));
CREATE POLICY atc_escalation_forms_update ON public.atc_escalation_forms
  FOR UPDATE USING (is_account_member(account_id, 'admin'))
  WITH CHECK (is_account_member(account_id, 'admin'));
CREATE POLICY atc_escalation_forms_delete ON public.atc_escalation_forms
  FOR DELETE USING (is_account_member(account_id, 'admin'));

DROP TRIGGER IF EXISTS set_updated_at ON public.atc_escalation_forms;
CREATE TRIGGER set_updated_at
  BEFORE UPDATE ON public.atc_escalation_forms
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- ============================================================
-- 3. Escalamientos y rebotes
-- ============================================================

CREATE TABLE IF NOT EXISTS public.atc_escalations (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  conversation_id UUID REFERENCES public.conversations(id) ON DELETE CASCADE,
  ticket_id UUID REFERENCES public.support_tickets(id) ON DELETE CASCADE,
  from_queue_id UUID,
  to_queue_id UUID NOT NULL,
  form_id UUID REFERENCES public.atc_escalation_forms(id) ON DELETE SET NULL,
  form_data JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (
    jsonb_typeof(form_data) = 'object'
  ),
  note TEXT CHECK (note IS NULL OR char_length(note) <= 1000),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'accepted', 'returned', 'cancelled')
  ),
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  accepted_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  accepted_at TIMESTAMPTZ,
  returned_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  returned_at TIMESTAMPTZ,
  return_reason TEXT CHECK (
    return_reason IS NULL OR char_length(btrim(return_reason)) BETWEEN 5 AND 1000
  ),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- Debe apuntar a una conversación o a un ticket, nunca a ninguno.
  CONSTRAINT atc_escalations_target_check CHECK (
    conversation_id IS NOT NULL OR ticket_id IS NOT NULL
  ),
  CONSTRAINT atc_escalations_to_queue_fkey
    FOREIGN KEY (to_queue_id, account_id)
    REFERENCES public.atc_queues(id, account_id),
  CONSTRAINT atc_escalations_from_queue_fkey
    FOREIGN KEY (from_queue_id, account_id)
    REFERENCES public.atc_queues(id, account_id)
);

COMMENT ON TABLE public.atc_escalations IS
  'Traspasos entre colas, con aceptación y rebote hacia la cola origen.';

CREATE INDEX IF NOT EXISTS idx_atc_escalations_queue
  ON public.atc_escalations(account_id, to_queue_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_atc_escalations_conversation
  ON public.atc_escalations(conversation_id, created_at DESC)
  WHERE conversation_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_atc_escalations_ticket
  ON public.atc_escalations(ticket_id, created_at DESC)
  WHERE ticket_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_atc_escalations_returned
  ON public.atc_escalations(account_id, returned_at DESC)
  WHERE status = 'returned';

-- Un solo escalamiento pendiente por conversación y por ticket.
CREATE UNIQUE INDEX IF NOT EXISTS idx_atc_escalations_one_pending_conv
  ON public.atc_escalations(conversation_id)
  WHERE status = 'pending' AND conversation_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_atc_escalations_one_pending_ticket
  ON public.atc_escalations(ticket_id)
  WHERE status = 'pending' AND ticket_id IS NOT NULL;

ALTER TABLE public.atc_escalations ENABLE ROW LEVEL SECURITY;

-- La conversación o el ticket deben ser del mismo negocio. Sin esto,
-- un agente podría insertar un escalamiento que apunte a un hilo de
-- otra cuenta con solo conocer su UUID.
CREATE OR REPLACE FUNCTION public.atc_escalation_target_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.conversation_id IS NOT NULL AND NOT EXISTS (
    SELECT 1
      FROM public.conversations c
     WHERE c.id = NEW.conversation_id
       AND c.account_id = NEW.account_id
  ) THEN
    RAISE EXCEPTION 'La conversación no pertenece al negocio del escalamiento.'
      USING ERRCODE = 'P0001';
  END IF;

  IF NEW.ticket_id IS NOT NULL AND NOT EXISTS (
    SELECT 1
      FROM public.support_tickets t
     WHERE t.id = NEW.ticket_id
       AND t.account_id = NEW.account_id
  ) THEN
    RAISE EXCEPTION 'El ticket no pertenece al negocio del escalamiento.'
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS atc_escalation_target_guard ON public.atc_escalations;
CREATE TRIGGER atc_escalation_target_guard
  BEFORE INSERT OR UPDATE OF conversation_id, ticket_id, account_id
  ON public.atc_escalations
  FOR EACH ROW EXECUTE FUNCTION public.atc_escalation_target_guard();

DROP POLICY IF EXISTS atc_escalations_select ON public.atc_escalations;
DROP POLICY IF EXISTS atc_escalations_insert ON public.atc_escalations;
DROP POLICY IF EXISTS atc_escalations_update ON public.atc_escalations;
DROP POLICY IF EXISTS atc_escalations_delete ON public.atc_escalations;

CREATE POLICY atc_escalations_select ON public.atc_escalations
  FOR SELECT USING (is_account_member(account_id));
CREATE POLICY atc_escalations_insert ON public.atc_escalations
  FOR INSERT WITH CHECK (is_account_member(account_id, 'agent'));
CREATE POLICY atc_escalations_update ON public.atc_escalations
  FOR UPDATE USING (is_account_member(account_id, 'agent'))
  WITH CHECK (is_account_member(account_id, 'agent'));
CREATE POLICY atc_escalations_delete ON public.atc_escalations
  FOR DELETE USING (is_account_member(account_id, 'admin'));

DROP TRIGGER IF EXISTS set_updated_at ON public.atc_escalations;
CREATE TRIGGER set_updated_at
  BEFORE UPDATE ON public.atc_escalations
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- Al cerrar la conversación, un escalamiento pendiente se cancela
-- para no bloquear el siguiente traspaso.
CREATE OR REPLACE FUNCTION public.atc_cancel_pending_escalations()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.status = 'closed' AND OLD.status IS DISTINCT FROM 'closed' THEN
    UPDATE public.atc_escalations
       SET status = 'cancelled',
           updated_at = NOW()
     WHERE conversation_id = NEW.id
       AND status = 'pending';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS atc_cancel_pending_escalations ON public.conversations;
CREATE TRIGGER atc_cancel_pending_escalations
  AFTER UPDATE OF status ON public.conversations
  FOR EACH ROW EXECUTE FUNCTION public.atc_cancel_pending_escalations();

-- ============================================================
-- 4. Validación de formularios
-- ============================================================

CREATE OR REPLACE FUNCTION public.atc_validate_escalation_form(
  p_fields JSONB,
  p_data JSONB
)
RETURNS TEXT[]
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  f JSONB;
  v_key TEXT;
  v_label TEXT;
  v_type TEXT;
  v_required BOOLEAN;
  v_value TEXT;
  v_options JSONB;
  v_missing TEXT[] := '{}';
BEGIN
  IF p_data IS NULL OR jsonb_typeof(p_data) <> 'object' THEN
    p_data := '{}'::jsonb;
  END IF;

  IF p_fields IS NULL OR jsonb_typeof(p_fields) <> 'array' THEN
    RETURN v_missing;
  END IF;

  FOR f IN SELECT * FROM jsonb_array_elements(p_fields) LOOP
    v_key := btrim(COALESCE(f->>'key', ''));
    IF v_key = '' THEN
      CONTINUE;
    END IF;

    v_label := COALESCE(NULLIF(btrim(f->>'label'), ''), v_key);
    v_type := COALESCE(NULLIF(btrim(f->>'type'), ''), 'text');
    v_required := COALESCE((f->>'required')::boolean, false);
    v_value := btrim(COALESCE(p_data->>v_key, ''));

    IF v_required AND v_value = '' THEN
      v_missing := array_append(v_missing, v_label);
      CONTINUE;
    END IF;

    IF v_value = '' THEN
      CONTINUE;
    END IF;

    IF v_type = 'number' AND v_value !~ '^-?[0-9]+([.][0-9]+)?$' THEN
      v_missing := array_append(v_missing, v_label || ' (número)');
    ELSIF v_type = 'date' AND v_value !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
      v_missing := array_append(v_missing, v_label || ' (fecha AAAA-MM-DD)');
    ELSIF v_type = 'select' THEN
      v_options := f->'options';
      IF jsonb_typeof(v_options) = 'array'
         AND NOT EXISTS (
           SELECT 1
             FROM jsonb_array_elements_text(v_options) AS opt(value)
            WHERE opt.value = v_value
         ) THEN
        v_missing := array_append(v_missing, v_label || ' (opción no válida)');
      END IF;
    END IF;
  END LOOP;

  RETURN v_missing;
END;
$$;

COMMENT ON FUNCTION public.atc_validate_escalation_form(JSONB, JSONB) IS
  'Devuelve las etiquetas de los campos obligatorios o inválidos de un formulario ATC.';

-- ============================================================
-- 5. RPC de escalamiento
-- ============================================================

CREATE OR REPLACE FUNCTION public.atc_escalate_conversation(
  p_conversation_id UUID,
  p_to_queue_id UUID,
  p_form_data JSONB DEFAULT '{}'::jsonb,
  p_note TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_account_id UUID;
  v_status TEXT;
  v_queue RECORD;
  v_form_id UUID;
  v_fields JSONB;
  v_missing TEXT[];
  v_escalation_id UUID;
  v_actor UUID := auth.uid();
BEGIN
  SELECT account_id, status
    INTO v_account_id, v_status
    FROM public.conversations
   WHERE id = p_conversation_id;

  IF v_account_id IS NULL THEN
    RAISE EXCEPTION 'La conversación no existe.';
  END IF;
  IF v_status = 'closed' THEN
    RAISE EXCEPTION 'Reabra la conversación antes de escalarla.';
  END IF;
  IF NOT is_account_member(v_account_id, 'agent') THEN
    RAISE EXCEPTION 'No tiene permiso para escalar esta conversación.';
  END IF;

  SELECT id, account_id, name, active
    INTO v_queue
    FROM public.atc_queues
   WHERE id = p_to_queue_id;

  IF v_queue.id IS NULL OR v_queue.account_id <> v_account_id THEN
    RAISE EXCEPTION 'La cola destino no pertenece a este negocio.';
  END IF;
  IF NOT v_queue.active THEN
    RAISE EXCEPTION 'La cola destino está inactiva.';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.atc_escalations
     WHERE conversation_id = p_conversation_id
       AND status = 'pending'
  ) THEN
    RAISE EXCEPTION 'Ya existe un escalamiento pendiente para esta conversación.';
  END IF;

  SELECT id, fields
    INTO v_form_id, v_fields
    FROM public.atc_escalation_forms
   WHERE queue_id = p_to_queue_id
     AND active
   ORDER BY created_at DESC
   LIMIT 1;

  v_missing := public.atc_validate_escalation_form(
    COALESCE(v_fields, '[]'::jsonb),
    p_form_data
  );

  IF coalesce(array_length(v_missing, 1), 0) > 0 THEN
    RAISE EXCEPTION 'Complete los campos obligatorios: %',
      array_to_string(v_missing, ', ');
  END IF;

  INSERT INTO public.atc_escalations (
    account_id, conversation_id, to_queue_id, form_id,
    form_data, note, created_by
  ) VALUES (
    v_account_id, p_conversation_id, p_to_queue_id, v_form_id,
    COALESCE(p_form_data, '{}'::jsonb), NULLIF(btrim(p_note), ''), v_actor
  )
  RETURNING id INTO v_escalation_id;

  UPDATE public.conversations
     SET status = 'escalated'
   WHERE id = p_conversation_id;

  INSERT INTO public.atc_conversation_events (
    account_id, conversation_id, event_type, actor_id, to_status, metadata
  ) VALUES (
    v_account_id, p_conversation_id, 'escalation_created', v_actor,
    'escalated',
    jsonb_build_object(
      'escalation_id', v_escalation_id,
      'queue_id', p_to_queue_id,
      'queue', v_queue.name
    )
  );

  RETURN v_escalation_id;
END;
$$;

COMMENT ON FUNCTION public.atc_escalate_conversation(UUID, UUID, JSONB, TEXT) IS
  'Escala una conversación a otra cola validando el formulario obligatorio.';

CREATE OR REPLACE FUNCTION public.atc_accept_escalation(
  p_escalation_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_esc public.atc_escalations%ROWTYPE;
  v_actor UUID := auth.uid();
BEGIN
  SELECT * INTO v_esc
    FROM public.atc_escalations
   WHERE id = p_escalation_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'El escalamiento no existe.';
  END IF;
  IF NOT is_account_member(v_esc.account_id, 'agent') THEN
    RAISE EXCEPTION 'No tiene permiso para aceptar este escalamiento.';
  END IF;
  IF v_esc.status <> 'pending' THEN
    RAISE EXCEPTION 'El escalamiento ya fue atendido.';
  END IF;

  UPDATE public.atc_escalations
     SET status = 'accepted',
         accepted_by = v_actor,
         accepted_at = NOW(),
         updated_at = NOW()
   WHERE id = p_escalation_id;

  IF v_esc.conversation_id IS NOT NULL THEN
    UPDATE public.conversations
       SET status = 'open',
           assigned_agent_id = v_actor
     WHERE id = v_esc.conversation_id;
  END IF;

  IF v_esc.conversation_id IS NOT NULL THEN
    INSERT INTO public.atc_conversation_events (
      account_id, conversation_id, event_type, actor_id, to_status, metadata
    ) VALUES (
      v_esc.account_id, v_esc.conversation_id, 'escalation_accepted', v_actor,
      'open',
      jsonb_build_object(
        'escalation_id', v_esc.id,
        'queue_id', v_esc.to_queue_id
      )
    );
  END IF;
END;
$$;

COMMENT ON FUNCTION public.atc_accept_escalation(UUID) IS
  'Acepta un escalamiento y devuelve el hilo a la atención activa.';

CREATE OR REPLACE FUNCTION public.atc_return_escalation(
  p_escalation_id UUID,
  p_reason TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_esc public.atc_escalations%ROWTYPE;
  v_actor UUID := auth.uid();
  v_reason TEXT := btrim(COALESCE(p_reason, ''));
BEGIN
  IF char_length(v_reason) < 5 THEN
    RAISE EXCEPTION 'Escriba el motivo del rebote (mínimo 5 caracteres).';
  END IF;

  SELECT * INTO v_esc
    FROM public.atc_escalations
   WHERE id = p_escalation_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'El escalamiento no existe.';
  END IF;
  IF NOT is_account_member(v_esc.account_id, 'agent') THEN
    RAISE EXCEPTION 'No tiene permiso para devolver este escalamiento.';
  END IF;
  IF v_esc.status <> 'pending' THEN
    RAISE EXCEPTION 'El escalamiento ya fue atendido.';
  END IF;

  UPDATE public.atc_escalations
     SET status = 'returned',
         returned_by = v_actor,
         returned_at = NOW(),
         return_reason = v_reason,
         updated_at = NOW()
   WHERE id = p_escalation_id;

  IF v_esc.conversation_id IS NOT NULL THEN
    UPDATE public.conversations
       SET status = 'open',
           assigned_agent_id = COALESCE(
             v_esc.created_by,
             assigned_agent_id
           )
     WHERE id = v_esc.conversation_id;

    INSERT INTO public.atc_conversation_events (
      account_id, conversation_id, event_type, actor_id, to_status, metadata
    ) VALUES (
      v_esc.account_id, v_esc.conversation_id, 'escalation_returned', v_actor,
      'open',
      jsonb_build_object(
        'escalation_id', v_esc.id,
        'queue_id', v_esc.to_queue_id,
        'reason', v_reason
      )
    );
  END IF;
END;
$$;

COMMENT ON FUNCTION public.atc_return_escalation(UUID, TEXT) IS
  'Devuelve un escalamiento con motivo y devuelve el hilo a la atención.';

-- ============================================================
-- 6. Eventos nuevos de la bitácora
-- ============================================================

ALTER TABLE public.atc_conversation_events
  DROP CONSTRAINT IF EXISTS atc_conversation_events_event_type_check;
ALTER TABLE public.atc_conversation_events
  ADD CONSTRAINT atc_conversation_events_event_type_check
  CHECK (event_type IN (
    'created',
    'status_changed',
    'assigned',
    'first_human_reply',
    'reopened',
    'closed',
    'escalated',
    'snoozed',
    'issue_code_changed',
    'escalation_created',
    'escalation_accepted',
    'escalation_returned'
  ));

-- ============================================================
-- 7. Colas y formularios por defecto
-- ============================================================

INSERT INTO public.atc_queues (
  account_id, code, name, description, kind, color, sort_order
)
SELECT
  a.id,
  d.code,
  d.name,
  d.description,
  d.kind,
  d.color,
  d.sort_order
FROM public.accounts a
CROSS JOIN (
  VALUES
    ('N1', 'Atención N1', 'Primer contacto y triaje general.', 'n1', '#0ea5e9', 10),
    ('PAGOS', 'Validación de pagos', 'Pagos reportados, referencias y conciliación.', 'payments', '#10b981', 20),
    ('N2', 'Soporte N2', 'Casos técnicos que requieren especialista.', 'n2', '#8b5cf6', 30),
    ('QA', 'Calidad / QA', 'Revisión de atención, rúbricas y excepciones.', 'qa', '#f59e0b', 40)
) AS d(code, name, description, kind, color, sort_order)
ON CONFLICT (account_id, code) DO NOTHING;

INSERT INTO public.atc_escalation_forms (
  account_id, queue_id, name, instructions, fields
)
SELECT
  q.account_id,
  q.id,
  CASE q.kind
    WHEN 'payments' THEN 'Validación de pago'
    ELSE 'Formulario de ' || q.name
  END,
  CASE q.kind
    WHEN 'payments' THEN
      'Confirme que el pago no está aplicado y complete la referencia antes de escalar. El equipo de Validación de pagos revisará el caso.'
    ELSE
      'Explique qué se intentó y qué necesita del siguiente nivel. No escale sin haber registrado la gestión.'
  END,
  CASE q.kind
    WHEN 'payments' THEN
      '[
        {"key":"cedula","label":"Cédula del cliente","type":"text","required":true},
        {"key":"banco","label":"Banco","type":"text","required":true},
        {"key":"referencia","label":"Referencia","type":"text","required":true},
        {"key":"monto","label":"Monto (USD)","type":"number","required":true},
        {"key":"fecha","label":"Fecha del pago","type":"date","required":true},
        {"key":"detalle","label":"Detalle del caso","type":"textarea","required":true}
      ]'::jsonb
    ELSE
      '[
        {"key":"motivo","label":"Motivo","type":"text","required":true},
        {"key":"gestion","label":"Gestión realizada","type":"textarea","required":true},
        {"key":"detalle","label":"Detalle para el siguiente nivel","type":"textarea","required":true}
      ]'::jsonb
  END
FROM public.atc_queues q
WHERE NOT EXISTS (
  SELECT 1
    FROM public.atc_escalation_forms f
   WHERE f.queue_id = q.id
);

-- ============================================================
-- 8. Permisos
-- ============================================================

GRANT SELECT, INSERT, UPDATE, DELETE ON public.atc_queues TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.atc_escalation_forms TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.atc_escalations TO authenticated;
GRANT ALL ON public.atc_queues, public.atc_escalation_forms, public.atc_escalations
  TO service_role;

GRANT EXECUTE ON FUNCTION public.atc_validate_escalation_form(JSONB, JSONB)
  TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.atc_escalate_conversation(UUID, UUID, JSONB, TEXT)
  TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.atc_accept_escalation(UUID)
  TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.atc_return_escalation(UUID, TEXT)
  TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
