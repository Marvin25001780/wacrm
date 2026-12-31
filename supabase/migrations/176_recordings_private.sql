-- ============================================================
-- 176_recordings_private.sql
--
-- El bucket `recordings` guardaba las grabaciones de llamadas como
-- público: cualquiera con la URL (cuenta + UUID de llamada) podía
-- descargar el audio sin sesión.
--
-- Cambios:
--   1. Bucket privado (public = false) y límite de 100 MB por archivo.
--   2. Sin policies de lectura pública: las lecturas se hacen con
--      URLs firmadas que emite el servidor (service_role) después de
--      validar sesión, rol y pertenencia a la cuenta. Ver
--      src/app/api/telephony/calls/[id]/recording/route.ts y
--      src/lib/telephony/recording-url.ts.
--
-- Idempotente.
-- ============================================================

BEGIN;

UPDATE storage.buckets
   SET public = false,
       file_size_limit = COALESCE(file_size_limit, 104857600)
 WHERE id = 'recordings';

-- Elimina cualquier policy antigua que permitiera leer `recordings`
-- sin comprobar membresía del negocio.
DO $$
DECLARE
  pol RECORD;
BEGIN
  FOR pol IN
    SELECT policyname
      FROM pg_policies
     WHERE schemaname = 'storage'
       AND tablename = 'objects'
       AND (
         COALESCE(qual, '') ILIKE '%recordings%'
         OR COALESCE(with_check, '') ILIKE '%recordings%'
       )
       AND (qual IS NULL OR qual !~* 'is_account_member')
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON storage.objects', pol.policyname);
  END LOOP;
END;
$$;

NOTIFY pgrst, 'reload schema';

COMMIT;
