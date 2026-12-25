-- ============================================================
-- 166_backup_bucket.sql — bucket privado para respaldos
--
-- Crea (si no existe) el bucket privado `backups`, donde el script
-- `scripts/backups/backup.sh` sube los respaldos cifrados de la
-- base de datos mediante service_role desde GitHub Actions.
--
-- No se crean policies: solo service_role (servidor/CLI) puede
-- leer o escribir en el bucket. `public = false`.
--
-- Idempotente — seguro de ejecutar varias veces.
-- ============================================================

INSERT INTO storage.buckets (id, name, public, file_size_limit)
VALUES ('backups', 'backups', FALSE, 5368709120)
ON CONFLICT (id) DO UPDATE
  SET public = FALSE,
      file_size_limit = EXCLUDED.file_size_limit;
