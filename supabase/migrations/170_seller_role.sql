-- ============================================================
-- 170_seller_role.sql — Agrega el rol Seller al enum
--
-- Debe aplicarse en SU PROPIA transacción antes de la 171/172
-- (Postgres no permite usar un valor nuevo de enum en la misma
-- transacción en la que se agrega).
--
-- `seller` es un rol SOLO del POS (vender en mostrador). No tiene
-- rango en `is_account_member` ni en `roleRank` de TS: no hereda
-- bandeja, contactos, cobranza, ATC ni configuración del CRM.
-- ============================================================

ALTER TYPE public.account_role_enum ADD VALUE IF NOT EXISTS 'seller';
