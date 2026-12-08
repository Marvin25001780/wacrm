-- ============================================================
-- 147_collection_call_booking.sql — agenda pública de cobranza
--
-- El deudor reserva una llamada con su gestor desde el mismo enlace
-- del portal (140), sin Calendly ni cuenta externa. Reutiliza:
--
--   * `collection_settings`: zona horaria y horario de gestión;
--   * `collection_debtors.assigned_to`: el gestor de la cartera;
--   * `collection_portal_tokens`: el token identifica al deudor;
--   * `notifications`: aviso interno al gestor.
--
-- Reglas:
--   * solo se reserva dentro del horario del negocio, de lunes a
--     sábado, entre hoy y 7 días, con 2 horas de anticipación;
--   * turnos de 30 minutos alineados en :00 y :30;
--   * un gestor no puede tener dos llamadas a la misma hora;
--   * un deudor no acumula dos citas abiertas: si ya tiene una, se
--     devuelve la existente (idempotente);
--   * si el horario está apagado (inicio >= fin) no hay agenda;
--   * la tabla no acepta escritura desde el navegador: solo las RPC
--     SECURITY DEFINER escriben.
--
-- Requiere 073, 125, 140 y 146. Idempotente.
-- ============================================================

-- ============================================================
-- 1. Citas
-- ============================================================
CREATE TABLE IF NOT EXISTS public.collection_call_bookings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  debtor_id UUID NOT NULL REFERENCES public.collection_debtors(id) ON DELETE CASCADE,
  -- Mismo identificador que `collection_debtors.assigned_to`.
  collector_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  portal_token_id UUID REFERENCES public.collection_portal_tokens(id) ON DELETE SET NULL,
  scheduled_at TIMESTAMPTZ NOT NULL,
  duration_minutes INT NOT NULL DEFAULT 30
    CHECK (duration_minutes BETWEEN 15 AND 120),
  status TEXT NOT NULL DEFAULT 'booked'
    CHECK (status IN ('booked', 'completed', 'no_show', 'cancelled')),
  booking_code TEXT NOT NULL UNIQUE,
  debtor_note TEXT
    CHECK (debtor_note IS NULL OR char_length(debtor_note) <= 500),
  ip_address TEXT,
  user_agent TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at TIMESTAMPTZ,
  cancelled_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL
);

-- Un gestor no puede tener dos llamadas abiertas en el mismo instante.
-- Sin gestor asignado no hay conflicto posible: lo resuelve la consola.
CREATE UNIQUE INDEX IF NOT EXISTS idx_collection_call_bookings_slot
  ON public.collection_call_bookings(account_id, collector_id, scheduled_at)
  WHERE status = 'booked' AND collector_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_collection_call_bookings_debtor
  ON public.collection_call_bookings(debtor_id, scheduled_at DESC);
CREATE INDEX IF NOT EXISTS idx_collection_call_bookings_agenda
  ON public.collection_call_bookings(account_id, scheduled_at);

ALTER TABLE public.collection_call_bookings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS collection_call_bookings_select
  ON public.collection_call_bookings;

-- El equipo ve la agenda. No hay políticas de escritura: las RPC de
-- abajo son la única vía.
CREATE POLICY collection_call_bookings_select
  ON public.collection_call_bookings
  FOR SELECT USING (public.is_account_member(account_id));

-- ============================================================
-- 2. Forma pública de una cita
-- ============================================================
CREATE OR REPLACE FUNCTION public.collection_booking_json(p_booking_id UUID)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'id', b.id,
    'booking_code', b.booking_code,
    'scheduled_at', b.scheduled_at,
    'duration_minutes', b.duration_minutes,
    'status', b.status,
    'note', b.debtor_note,
    -- Nombre del gestor, nunca su teléfono ni su correo.
    'collector_name', COALESCE(
      NULLIF(btrim(am.display_name), ''),
      NULLIF(btrim(p.full_name), '')
    ),
    'timezone', COALESCE(NULLIF(btrim(s.timezone), ''), 'America/Caracas')
  )
  FROM public.collection_call_bookings b
  LEFT JOIN public.profiles p
    ON p.id = b.collector_id
  LEFT JOIN public.account_members am
    ON am.user_id = p.user_id
   AND am.account_id = b.account_id
  LEFT JOIN public.collection_settings s
    ON s.account_id = b.account_id
  WHERE b.id = p_booking_id;
$$;

COMMENT ON FUNCTION public.collection_booking_json(UUID) IS
  'Cita en su forma pública: sin documento, teléfono ni correo del deudor.';

-- ============================================================
-- 3. Horarios disponibles
--
-- El portal pide los turnos y elige. La función no acepta un
-- debtor_id: el token manda.
-- ============================================================
CREATE OR REPLACE FUNCTION public.collection_portal_booking_options(p_token TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_token public.collection_portal_tokens;
  v_tz TEXT;
  v_start TIME;
  v_end TIME;
  v_enabled BOOLEAN;
  v_today DATE;
  v_lead TIMESTAMPTZ;
  v_day DATE;
  v_slot TIME;
  v_at TIMESTAMPTZ;
  v_collector UUID;
  v_booking public.collection_call_bookings;
  v_slots JSONB := '[]'::jsonb;
  v_i INT;
BEGIN
  IF p_token IS NULL OR btrim(p_token) = '' THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'not_found');
  END IF;

  SELECT t.* INTO v_token
    FROM public.collection_portal_tokens t
   WHERE t.token_hash = encode(sha256(convert_to(btrim(p_token), 'UTF8')), 'hex');

  IF v_token.id IS NULL THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'not_found');
  END IF;
  IF v_token.revoked_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'revoked');
  END IF;
  IF v_token.expires_at <= NOW() THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'expired');
  END IF;

  SELECT COALESCE(NULLIF(btrim(s.timezone), ''), 'America/Caracas'),
         s.business_hours_start,
         s.business_hours_end
    INTO v_tz, v_start, v_end
    FROM public.collection_settings s
   WHERE s.account_id = v_token.account_id;

  v_tz := COALESCE(v_tz, 'America/Caracas');
  v_start := COALESCE(v_start, TIME '09:00');
  v_end := COALESCE(v_end, TIME '18:00');
  v_enabled := v_end > v_start;

  BEGIN
    v_today := (NOW() AT TIME ZONE v_tz)::DATE;
  EXCEPTION WHEN OTHERS THEN
    v_tz := 'America/Caracas';
    v_today := (NOW() AT TIME ZONE v_tz)::DATE;
  END;

  SELECT d.assigned_to INTO v_collector
    FROM public.collection_debtors d
   WHERE d.id = v_token.debtor_id
     AND d.account_id = v_token.account_id;

  -- Si ya tiene una cita abierta, esa manda: no se ofrecen más turnos.
  SELECT b.* INTO v_booking
    FROM public.collection_call_bookings b
   WHERE b.account_id = v_token.account_id
     AND b.debtor_id = v_token.debtor_id
     AND b.status = 'booked'
     AND b.scheduled_at > NOW()
   ORDER BY b.scheduled_at
   LIMIT 1;

  IF v_booking.id IS NOT NULL THEN
    RETURN jsonb_build_object(
      'ok', TRUE,
      'enabled', v_enabled,
      'timezone', v_tz,
      'slots', '[]'::jsonb,
      'booking', public.collection_booking_json(v_booking.id)
    );
  END IF;

  IF NOT v_enabled THEN
    RETURN jsonb_build_object(
      'ok', TRUE,
      'enabled', FALSE,
      'timezone', v_tz,
      'slots', '[]'::jsonb,
      'booking', NULL
    );
  END IF;

  v_lead := NOW() + interval '2 hours';

  <<slots>>
  FOR v_i IN 0..7 LOOP
    v_day := v_today + v_i;
    -- Domingo no se atiende.
    CONTINUE WHEN EXTRACT(ISODOW FROM v_day) = 7;

    v_slot := v_start;
    WHILE v_slot + interval '30 minutes' <= v_end LOOP
      IF jsonb_array_length(v_slots) >= 200 THEN
        EXIT slots;
      END IF;

      v_at := (v_day + v_slot) AT TIME ZONE v_tz;

      IF v_at >= v_lead
         AND (
           v_collector IS NULL
           OR NOT EXISTS (
             SELECT 1
               FROM public.collection_call_bookings b
              WHERE b.account_id = v_token.account_id
                AND b.collector_id = v_collector
                AND b.scheduled_at = v_at
                AND b.status = 'booked'
           )
         )
      THEN
        v_slots := v_slots || jsonb_build_object(
          'at', v_at,
          'date', to_char(v_day, 'YYYY-MM-DD'),
          'time', to_char(v_slot, 'HH24:MI')
        );
      END IF;

      v_slot := v_slot + interval '30 minutes';
    END LOOP;
  END LOOP;

  RETURN jsonb_build_object(
    'ok', TRUE,
    'enabled', TRUE,
    'timezone', v_tz,
    'slots', v_slots,
    'booking', NULL
  );
END;
$$;

COMMENT ON FUNCTION public.collection_portal_booking_options(TEXT) IS
  'Turnos libres de los próximos 7 días según horario del negocio y agenda del gestor.';

-- ============================================================
-- 4. Reservar desde el portal
-- ============================================================
CREATE OR REPLACE FUNCTION public.collection_portal_book_call(
  p_token TEXT,
  p_scheduled_at TIMESTAMPTZ,
  p_note TEXT DEFAULT NULL,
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
  v_tz TEXT;
  v_start TIME;
  v_end TIME;
  v_enabled BOOLEAN;
  v_today DATE;
  v_lead TIMESTAMPTZ;
  v_local TIMESTAMP;
  v_day DATE;
  v_time TIME;
  v_collector UUID;
  v_collector_user UUID;
  v_debtor_name TEXT;
  v_existing public.collection_call_bookings;
  v_booking public.collection_call_bookings;
  v_note TEXT;
  v_code TEXT;
BEGIN
  IF p_token IS NULL OR btrim(p_token) = '' OR p_scheduled_at IS NULL THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'invalid_slot');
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

  SELECT COALESCE(NULLIF(btrim(s.timezone), ''), 'America/Caracas'),
         s.business_hours_start,
         s.business_hours_end
    INTO v_tz, v_start, v_end
    FROM public.collection_settings s
   WHERE s.account_id = v_token.account_id;

  v_tz := COALESCE(v_tz, 'America/Caracas');
  v_start := COALESCE(v_start, TIME '09:00');
  v_end := COALESCE(v_end, TIME '18:00');
  v_enabled := v_end > v_start;

  BEGIN
    v_today := (NOW() AT TIME ZONE v_tz)::DATE;
  EXCEPTION WHEN OTHERS THEN
    v_tz := 'America/Caracas';
    v_today := (NOW() AT TIME ZONE v_tz)::DATE;
  END;

  -- Bloquea al deudor para que dos pestañas no reserven a la vez.
  SELECT d.assigned_to, d.name
    INTO v_collector, v_debtor_name
    FROM public.collection_debtors d
   WHERE d.id = v_token.debtor_id
     AND d.account_id = v_token.account_id
   FOR UPDATE;

  IF v_debtor_name IS NULL THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'not_found');
  END IF;

  -- Idempotente: si ya reservó, se devuelve la misma cita.
  SELECT b.* INTO v_existing
    FROM public.collection_call_bookings b
   WHERE b.account_id = v_token.account_id
     AND b.debtor_id = v_token.debtor_id
     AND b.status = 'booked'
     AND b.scheduled_at > NOW()
   ORDER BY b.scheduled_at
   LIMIT 1;

  IF v_existing.id IS NOT NULL THEN
    RETURN jsonb_build_object(
      'ok', TRUE,
      'already_booked', TRUE,
      'booking', public.collection_booking_json(v_existing.id)
    );
  END IF;

  IF NOT v_enabled THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'disabled');
  END IF;

  v_lead := NOW() + interval '2 hours';
  IF p_scheduled_at < v_lead THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'past');
  END IF;

  v_local := p_scheduled_at AT TIME ZONE v_tz;
  v_day := v_local::DATE;
  v_time := v_local::TIME;

  IF v_day < v_today
     OR v_day > v_today + 7
     OR EXTRACT(ISODOW FROM v_day) = 7
     OR v_time < v_start
     OR v_time + interval '30 minutes' > v_end
     OR p_scheduled_at <> date_trunc('minute', p_scheduled_at)
     OR (EXTRACT(MINUTE FROM v_time)::INT % 30) <> 0
     OR EXTRACT(SECOND FROM v_time) <> 0
  THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'invalid_slot');
  END IF;

  IF v_collector IS NOT NULL
     AND EXISTS (
       SELECT 1
         FROM public.collection_call_bookings b
        WHERE b.account_id = v_token.account_id
          AND b.collector_id = v_collector
          AND b.scheduled_at = p_scheduled_at
          AND b.status = 'booked'
     )
  THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'taken');
  END IF;

  v_note := NULLIF(
    left(btrim(regexp_replace(COALESCE(p_note, ''), '[[:cntrl:]]+', ' ', 'g')), 500),
    ''
  );
  v_code := 'CITA-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10));

  BEGIN
    INSERT INTO public.collection_call_bookings (
      account_id,
      debtor_id,
      collector_id,
      portal_token_id,
      scheduled_at,
      duration_minutes,
      status,
      booking_code,
      debtor_note,
      ip_address,
      user_agent
    )
    VALUES (
      v_token.account_id,
      v_token.debtor_id,
      v_collector,
      v_token.id,
      p_scheduled_at,
      30,
      'booked',
      v_code,
      v_note,
      left(NULLIF(btrim(COALESCE(p_ip, '')), ''), 64),
      left(NULLIF(btrim(COALESCE(p_user_agent, '')), ''), 500)
    )
    RETURNING * INTO v_booking;
  EXCEPTION WHEN unique_violation THEN
    -- Otra pestaña tomó el turno entre la comprobación y el INSERT.
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'taken');
  END;

  -- Aviso interno al gestor. Nunca bloquea la reserva.
  IF v_collector IS NOT NULL THEN
    SELECT p.user_id INTO v_collector_user
      FROM public.profiles p
     WHERE p.id = v_collector;

    IF v_collector_user IS NOT NULL THEN
      BEGIN
        INSERT INTO public.notifications (
          account_id, user_id, type, title, body
        ) VALUES (
          v_token.account_id,
          v_collector_user,
          'collection_call_booked',
          'Llamada agendada',
          v_debtor_name || ' reservó una llamada para el '
            || to_char(p_scheduled_at AT TIME ZONE v_tz, 'DD/MM/YYYY HH24:MI')
        );
      EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'No se pudo notificar la cita %: %', v_booking.id, SQLERRM;
      END;
    END IF;
  END IF;

  UPDATE public.collection_portal_tokens
     SET last_used_at = NOW(),
         use_count = use_count + 1
   WHERE id = v_token.id;

  RETURN jsonb_build_object(
    'ok', TRUE,
    'already_booked', FALSE,
    'booking', public.collection_booking_json(v_booking.id)
  );
END;
$$;

COMMENT ON FUNCTION public.collection_portal_book_call(TEXT, TIMESTAMPTZ, TEXT, TEXT, TEXT) IS
  'Reserva una llamada desde el portal; valida token, horario, anticipación y choque de agenda.';

-- ============================================================
-- 5. Cancelar desde el portal
--
-- El deudor puede liberar el turno si no podrá asistir. Solo su
-- propia cita, solo si sigue abierta y en el futuro.
-- ============================================================
CREATE OR REPLACE FUNCTION public.collection_portal_cancel_call(
  p_token TEXT,
  p_booking_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_token public.collection_portal_tokens;
  v_booking public.collection_call_bookings;
BEGIN
  IF p_token IS NULL OR btrim(p_token) = '' OR p_booking_id IS NULL THEN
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

  SELECT b.* INTO v_booking
    FROM public.collection_call_bookings b
   WHERE b.id = p_booking_id
     AND b.account_id = v_token.account_id
     AND b.debtor_id = v_token.debtor_id
   FOR UPDATE;

  IF v_booking.id IS NULL THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'not_found');
  END IF;
  IF v_booking.status <> 'booked' THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'closed');
  END IF;
  IF v_booking.scheduled_at <= NOW() THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'past');
  END IF;

  UPDATE public.collection_call_bookings
     SET status = 'cancelled',
         resolved_at = NOW(),
         updated_at = NOW()
   WHERE id = v_booking.id;

  RETURN jsonb_build_object(
    'ok', TRUE,
    'booking', public.collection_booking_json(v_booking.id)
  );
END;
$$;

COMMENT ON FUNCTION public.collection_portal_cancel_call(TEXT, UUID) IS
  'El deudor cancela su propia cita desde el portal.';

-- ============================================================
-- 6. Cerrar desde el equipo
--
-- completed / no_show / cancelled. Solo miembros con rol agent.
-- ============================================================
CREATE OR REPLACE FUNCTION public.collection_resolve_call_booking(
  p_booking_id UUID,
  p_status TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_booking public.collection_call_bookings;
  v_me UUID;
BEGIN
  IF p_booking_id IS NULL OR p_status NOT IN ('completed', 'no_show', 'cancelled') THEN
    RAISE EXCEPTION 'Estado de cita inválido.' USING ERRCODE = '22023';
  END IF;

  SELECT b.* INTO v_booking
    FROM public.collection_call_bookings b
   WHERE b.id = p_booking_id
   FOR UPDATE;

  IF v_booking.id IS NULL THEN
    RAISE EXCEPTION 'La cita no existe.' USING ERRCODE = 'P0002';
  END IF;

  IF NOT public.is_account_member(v_booking.account_id, 'agent') THEN
    RAISE EXCEPTION 'No perteneces a este negocio.' USING ERRCODE = '42501';
  END IF;

  IF v_booking.status <> 'booked' THEN
    RAISE EXCEPTION 'La cita ya está cerrada.' USING ERRCODE = 'P0001';
  END IF;

  IF p_status = 'cancelled' THEN
    SELECT p.id INTO v_me
      FROM public.profiles p
     WHERE p.user_id = auth.uid();
  END IF;

  UPDATE public.collection_call_bookings
     SET status = p_status,
         resolved_at = NOW(),
         cancelled_by = v_me,
         updated_at = NOW()
   WHERE id = v_booking.id;

  RETURN public.collection_booking_json(v_booking.id);
END;
$$;

COMMENT ON FUNCTION public.collection_resolve_call_booking(UUID, TEXT) IS
  'El equipo marca una cita como cumplida, no asistió o cancelada.';

-- ============================================================
-- 7. Agenda del equipo
--
-- Devuelve las citas de las cuentas a las que pertenece quien llama,
-- con nombre del deudor y del gestor resueltos (bajo RLS `profiles`
-- solo deja ver el perfil propio). `is_mine` compara el gestor con
-- el usuario actual para filtrar "mis llamadas".
-- ============================================================
CREATE OR REPLACE FUNCTION public.collection_team_agenda(
  p_from TIMESTAMPTZ DEFAULT NULL,
  p_to TIMESTAMPTZ DEFAULT NULL
)
RETURNS TABLE (
  id UUID,
  account_id UUID,
  debtor_id UUID,
  debtor_name TEXT,
  collector_id UUID,
  collector_name TEXT,
  scheduled_at TIMESTAMPTZ,
  duration_minutes INT,
  status TEXT,
  booking_code TEXT,
  debtor_note TEXT,
  is_mine BOOLEAN
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT b.id,
         b.account_id,
         b.debtor_id,
         d.name,
         b.collector_id,
         COALESCE(NULLIF(btrim(m.display_name), ''), NULLIF(btrim(p.full_name), '')),
         b.scheduled_at,
         b.duration_minutes,
         b.status,
         b.booking_code,
         b.debtor_note,
         (p.user_id IS NOT NULL AND p.user_id = auth.uid())
    FROM public.collection_call_bookings b
    JOIN public.collection_debtors d
      ON d.id = b.debtor_id
    LEFT JOIN public.profiles p
      ON p.id = b.collector_id
    LEFT JOIN public.account_members m
      ON m.user_id = p.user_id
     AND m.account_id = b.account_id
   WHERE b.account_id IN (
           SELECT am.account_id
             FROM public.account_members am
            WHERE am.user_id = auth.uid()
         )
     AND (p_from IS NULL OR b.scheduled_at >= p_from)
     AND (p_to IS NULL OR b.scheduled_at <= p_to)
   ORDER BY b.scheduled_at;
$$;

COMMENT ON FUNCTION public.collection_team_agenda(TIMESTAMPTZ, TIMESTAMPTZ) IS
  'Citas de las cuentas del usuario con nombres resueltos; `is_mine` marca al gestor actual.';

-- ============================================================
-- 8. Aviso interno: nuevo tipo de notificación
-- ============================================================
ALTER TABLE public.notifications
  DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE public.notifications
  ADD CONSTRAINT notifications_type_check
  CHECK (type IN ('conversation_assigned', 'collection_call_booked'));

-- ============================================================
-- 9. Permisos
-- ============================================================
REVOKE ALL ON FUNCTION public.collection_booking_json(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.collection_portal_booking_options(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.collection_portal_book_call(TEXT, TIMESTAMPTZ, TEXT, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.collection_portal_cancel_call(TEXT, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.collection_resolve_call_booking(UUID, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.collection_team_agenda(TIMESTAMPTZ, TIMESTAMPTZ) FROM PUBLIC;

ALTER FUNCTION public.collection_booking_json(UUID) OWNER TO postgres;
ALTER FUNCTION public.collection_portal_booking_options(TEXT) OWNER TO postgres;
ALTER FUNCTION public.collection_portal_book_call(TEXT, TIMESTAMPTZ, TEXT, TEXT, TEXT) OWNER TO postgres;
ALTER FUNCTION public.collection_portal_cancel_call(TEXT, UUID) OWNER TO postgres;
ALTER FUNCTION public.collection_resolve_call_booking(UUID, TEXT) OWNER TO postgres;
ALTER FUNCTION public.collection_team_agenda(TIMESTAMPTZ, TIMESTAMPTZ) OWNER TO postgres;

GRANT EXECUTE ON FUNCTION public.collection_booking_json(UUID)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.collection_portal_booking_options(TEXT)
  TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.collection_portal_book_call(TEXT, TIMESTAMPTZ, TEXT, TEXT, TEXT)
  TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.collection_portal_cancel_call(TEXT, UUID)
  TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.collection_resolve_call_booking(UUID, TEXT)
  TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.collection_team_agenda(TIMESTAMPTZ, TIMESTAMPTZ)
  TO authenticated, service_role;

REVOKE ALL ON public.collection_call_bookings FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.collection_call_bookings FROM authenticated;
GRANT SELECT ON public.collection_call_bookings TO authenticated;
GRANT ALL ON public.collection_call_bookings TO service_role;

NOTIFY pgrst, 'reload schema';

-- ============================================================
-- Rollback
--
--   DROP FUNCTION IF EXISTS public.collection_resolve_call_booking(UUID, TEXT);
--   DROP FUNCTION IF EXISTS public.collection_team_agenda(TIMESTAMPTZ, TIMESTAMPTZ);
--   DROP FUNCTION IF EXISTS public.collection_portal_cancel_call(TEXT, UUID);
--   DROP FUNCTION IF EXISTS public.collection_portal_book_call(TEXT, TIMESTAMPTZ, TEXT, TEXT, TEXT);
--   DROP FUNCTION IF EXISTS public.collection_portal_booking_options(TEXT);
--   DROP FUNCTION IF EXISTS public.collection_booking_json(UUID);
--   DROP TABLE IF EXISTS public.collection_call_bookings;
--   ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
--   ALTER TABLE public.notifications ADD CONSTRAINT notifications_type_check
--     CHECK (type IN ('conversation_assigned'));
--   NOTIFY pgrst, 'reload schema';
-- ============================================================
