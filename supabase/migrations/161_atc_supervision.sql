-- ============================================================
-- 161_atc_supervision.sql — Supervisión en vivo: umbrales de
-- tiempo muerto, pausas, almuerzo y conexión.
--
-- Requiere 158 (user_sessions) y 159/160 (rol supervisor).
--
--   * atc_supervision_settings: un registro por cuenta con los
--     umbrales en minutos que disparan alertas en /atc/supervision.
--     Valores por defecto: tiempo muerto 1, baño 15, pausa 15,
--     almuerzo 60 y conexión continua 480 (8 h).
--   * user_sessions: el supervisor del negocio puede leer las
--     sesiones activas de su cuenta para ver dispositivo, IP y
--     hora de inicio (conexión) en el panel en vivo.
--
-- Idempotente: se puede re-ejecutar.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.atc_supervision_settings (
  account_id          uuid PRIMARY KEY REFERENCES public.accounts(id) ON DELETE CASCADE,
  dead_time_minutes   integer NOT NULL DEFAULT 1
    CHECK (dead_time_minutes BETWEEN 1 AND 240),
  bathroom_minutes    integer NOT NULL DEFAULT 15
    CHECK (bathroom_minutes BETWEEN 1 AND 240),
  break_minutes       integer NOT NULL DEFAULT 15
    CHECK (break_minutes BETWEEN 1 AND 240),
  lunch_minutes       integer NOT NULL DEFAULT 60
    CHECK (lunch_minutes BETWEEN 1 AND 480),
  connection_minutes  integer NOT NULL DEFAULT 480
    CHECK (connection_minutes BETWEEN 15 AND 1440),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  updated_by          uuid REFERENCES auth.users(id) ON DELETE SET NULL
);

COMMENT ON TABLE public.atc_supervision_settings IS
  'Umbrales (minutos) que disparan alertas de supervisión en vivo por cuenta.';
COMMENT ON COLUMN public.atc_supervision_settings.dead_time_minutes IS
  'Agente disponible, conectado y sin llamada ni conversación abierta asignada.';
COMMENT ON COLUMN public.atc_supervision_settings.connection_minutes IS
  'Tiempo máximo de conexión continua desde el inicio de la sesión activa.';

ALTER TABLE public.atc_supervision_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS atc_supervision_settings_select ON public.atc_supervision_settings;
DROP POLICY IF EXISTS atc_supervision_settings_insert ON public.atc_supervision_settings;
DROP POLICY IF EXISTS atc_supervision_settings_update ON public.atc_supervision_settings;

CREATE POLICY atc_supervision_settings_select ON public.atc_supervision_settings
  FOR SELECT USING (is_account_member(account_id, 'supervisor'));
CREATE POLICY atc_supervision_settings_insert ON public.atc_supervision_settings
  FOR INSERT WITH CHECK (is_account_member(account_id, 'supervisor'));
CREATE POLICY atc_supervision_settings_update ON public.atc_supervision_settings
  FOR UPDATE USING (is_account_member(account_id, 'supervisor'))
  WITH CHECK (is_account_member(account_id, 'supervisor'));

GRANT SELECT, INSERT, UPDATE ON public.atc_supervision_settings TO authenticated;

DROP TRIGGER IF EXISTS set_updated_at ON public.atc_supervision_settings;
CREATE TRIGGER set_updated_at
  BEFORE UPDATE ON public.atc_supervision_settings
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- El supervisor puede leer las sesiones de su negocio (no editarlas:
-- la escritura sigue siendo solo para el dueño de la sesión).
DROP POLICY IF EXISTS user_sessions_select_supervisor_account ON public.user_sessions;
CREATE POLICY user_sessions_select_supervisor_account ON public.user_sessions
  FOR SELECT TO authenticated
  USING (account_id IS NOT NULL AND is_account_member(account_id, 'supervisor'));

CREATE INDEX IF NOT EXISTS idx_user_sessions_account_active
  ON public.user_sessions (account_id, created_at DESC)
  WHERE revoked_at IS NULL;

NOTIFY pgrst, 'reload schema';
