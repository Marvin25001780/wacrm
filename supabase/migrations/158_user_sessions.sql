-- ============================================================
-- 158_user_sessions.sql — Sesiones de usuario (dispositivos, IP,
-- última actividad y revocación).
--
-- La app registra una fila por dispositivo/sesión iniciada:
--   * `client_session_id` es un UUID generado en el navegador y
--     guardado en localStorage; viaja en el cuerpo de las llamadas
--     al API de sesiones (nunca en la URL).
--   * Al iniciar sesión en un dispositivo nuevo se marcan como
--     revocadas las demás sesiones activas del mismo user_id
--     (sesión única).
--   * El latido actualiza `last_seen_at`. Si la fila está revocada,
--     el cliente cierra sesión y redirige al login.
--   * `revoked_reason`: new_login | revoked_by_user | inactivity |
--     sign_out.
--
-- RLS: cada usuario solo ve/edita sus propias filas.
--
-- Idempotente: se puede re-ejecutar sin error.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.user_sessions (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  account_id         uuid,
  client_session_id  text NOT NULL,
  device_label       text NOT NULL DEFAULT 'Dispositivo desconocido',
  browser            text,
  os                 text,
  device_type        text,
  user_agent         text,
  ip                 text,
  city               text,
  region             text,
  country            text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  last_seen_at       timestamptz NOT NULL DEFAULT now(),
  revoked_at         timestamptz,
  revoked_reason     text,
  CONSTRAINT user_sessions_user_client_unique UNIQUE (user_id, client_session_id)
);

CREATE INDEX IF NOT EXISTS idx_user_sessions_user_seen
  ON public.user_sessions (user_id, last_seen_at DESC);

ALTER TABLE public.user_sessions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS user_sessions_select_own ON public.user_sessions;
CREATE POLICY user_sessions_select_own ON public.user_sessions
  FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS user_sessions_insert_own ON public.user_sessions;
CREATE POLICY user_sessions_insert_own ON public.user_sessions
  FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS user_sessions_update_own ON public.user_sessions;
CREATE POLICY user_sessions_update_own ON public.user_sessions
  FOR UPDATE TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

GRANT SELECT, INSERT, UPDATE ON public.user_sessions TO authenticated;

COMMENT ON TABLE public.user_sessions IS
  'Dispositivos/sesiones iniciadas por usuario. Latido en last_seen_at y revocación para sesión única.';
COMMENT ON COLUMN public.user_sessions.revoked_reason IS
  'Motivo de revocación: new_login, revoked_by_user, inactivity, sign_out.';
