-- ============================================================
-- 155_ai_business_hours.sql — Horario de atención de la IA
--
-- Agrega a `ai_configs` la configuración opcional de horario:
--   * business_hours_enabled: interruptor (nace apagado; sin esto la
--     IA responde a cualquier hora como hasta ahora).
--   * timezone: zona IANA para evaluar el horario (America/Caracas).
--   * business_hours: jsonb con los 7 días, p. ej.
--       { "mon": {"enabled": true, "start": "08:00", "end": "18:00"},
--         "sun": {"enabled": false, "start": "08:00", "end": "18:00"} }
--     Claves sun..sat. Si un día falta, la aplicación lo toma del
--     valor por defecto (lun-sáb 08:00-18:00, domingo cerrado). Un
--     start > end significa que la franja cruza la medianoche.
--
-- El motor de auto-respuesta consulta el horario antes de reclamar el
-- turno del bot: fuera de la franja no responde (motivo
-- `outside_hours`) y el mensaje queda en la bandeja para un asesor.
--
-- Idempotente: se puede re-ejecutar sin error.
-- ============================================================

ALTER TABLE public.ai_configs
  ADD COLUMN IF NOT EXISTS business_hours_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS timezone text NOT NULL DEFAULT 'America/Caracas',
  ADD COLUMN IF NOT EXISTS business_hours jsonb NOT NULL DEFAULT '{}'::jsonb;

COMMENT ON COLUMN public.ai_configs.business_hours_enabled IS
  'Si es true, la IA solo responde dentro de business_hours (zona timezone).';
COMMENT ON COLUMN public.ai_configs.timezone IS
  'Zona horaria IANA para evaluar el horario de atención de la IA.';
COMMENT ON COLUMN public.ai_configs.business_hours IS
  'Horario semanal por día (sun..sat) con enabled/start/end en formato HH:MM.';
