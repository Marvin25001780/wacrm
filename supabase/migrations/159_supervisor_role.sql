-- ============================================================
-- 159_supervisor_role.sql — Agrega el rol Supervisor al enum
--
-- Debe aplicarse en SU PROPIA transacción antes de la 160 (Postgres
-- no permite usar un valor nuevo de enum en la misma transacción en
-- la que se agrega, aunque sí permite ADD VALUE IF NOT EXISTS).
-- ============================================================

ALTER TYPE public.account_role_enum ADD VALUE IF NOT EXISTS 'supervisor';
