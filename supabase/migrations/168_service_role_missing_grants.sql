-- ============================================================
-- 168_service_role_missing_grants.sql — Permisos faltantes para
-- `service_role` en tablas usadas por crons/rutas internas.
--
-- Detectado en los logs de Postgres de producción:
--   42501 permission denied for table collection_reminder_settings
--   42501 permission denied for table external_integrations
--
-- El cron de recordatorios de cobranza lee `collection_reminder_settings`
-- con service_role (por eso fallaba cada hora), y las rutas internas de
-- integraciones externas leen `external_integrations` con el mismo rol.
--
-- Se conceden los mismos privilegios DML que ya tiene `authenticated`;
-- RLS sigue aplicando a los usuarios normales, y service_role ya
-- omite RLS por diseño en Supabase.
--
-- Idempotente. Requiere 132 y 134.
-- ============================================================

GRANT SELECT, INSERT, UPDATE, DELETE
  ON TABLE public.external_integrations
  TO service_role;

GRANT SELECT, INSERT, UPDATE, DELETE
  ON TABLE public.collection_reminder_settings
  TO service_role;

NOTIFY pgrst, 'reload schema';
