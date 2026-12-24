-- 163_grant_authenticated_missing_tables.sql
--
-- Corrección de privilegios: varias tablas creadas entre las migraciones
-- 057 y 156 tienen RLS y políticas por account_id, pero nunca recibieron
-- GRANT para el rol `authenticated`. Las rutas que usan el cliente SSR
-- (JWT del usuario) fallaban con 42501 "permission denied for table ..."
-- antes de llegar a RLS. Ejemplo visible: GET /api/cobranza/configuracion-pagos
-- devolvía 500 al leer collection_payment_settings.
--
-- Se conceden solo los privilegios DML que las rutas necesitan; las
-- políticas RLS existentes siguen limitando cada fila a su cuenta.

GRANT SELECT, INSERT, UPDATE, DELETE ON public.ai_unanswered_questions TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.bots TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.call_ai_evaluations TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.call_evaluations TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.collection_money_corrections TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.collection_payment_links TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.collection_payment_settings TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.collection_receipts TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.collection_reminder_log TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.collection_reminder_settings TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.outbound_campaign_contacts TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.outbound_campaigns TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.support_ticket_messages TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.support_tickets TO authenticated;

-- support_tickets.ticket_number es IDENTITY; el insert desde authenticated
-- necesita privilegios sobre su secuencia.
GRANT USAGE, SELECT ON SEQUENCE public.support_tickets_ticket_number_seq TO authenticated;

-- Recargar la caché de esquema de PostgREST (opcional, inmediato en Supabase).
NOTIFY pgrst, 'reload schema';
