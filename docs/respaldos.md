# Respaldos de la base de datos

Respaldo diario, cifrado y gratuito de la base de datos del CRM hacia el
bucket privado `backups` de Supabase Storage. No depende del plan de
Vercel ni de servicios de pago.

## Componentes

| Pieza | Ubicación |
| --- | --- |
| Bucket privado | Migración `supabase/migrations/166_backup_bucket.sql` (bucket `backups`, `public = false`) |
| Script | `scripts/backups/backup.sh` |
| Programador gratuito | GitHub Actions: `.github/workflows/backup.yml` (diario 07:00 UTC) |
| Documento | Este archivo |

El script:

1. Ejecuta `pg_dump` en formato custom (`--no-owner --no-privileges`).
   Usa la imagen Docker `postgres:17-alpine` si Docker está disponible
   (GitHub Actions lo está) o el `pg_dump` local en su defecto.
2. Cifra el volcado con AES-256-CBC + PBKDF2 (200 000 iteraciones) usando
   `BACKUP_ENCRYPTION_KEY`. La clave nunca se sube al bucket.
3. Sube el archivo `.dump.enc` y su `.sha256` por TUS (subida resumible,
   bloques de 5 MB) al bucket privado.
4. Aplica retención: borra los respaldos con más de `BACKUP_RETENTION_DAYS`
   días (por defecto 30).

Los respaldos se llaman `nexus-crm-YYYYMMDDTHHMMSSZ.dump.enc` (UTC).

## Configuración única

### 1. Aplicar la migración

Ejecute `supabase/migrations/166_backup_bucket.sql` en Supabase (SQL
Editor). Crea el bucket privado `backups` con límite de 5 GB por archivo.
No crea políticas: solo `service_role` puede leer o escribir.

### 2. Secretos en GitHub

En el repositorio: **Settings → Secrets and variables → Actions → New
repository secret**. Cree estos cuatro secretos:

| Secreto | Valor |
| --- | --- |
| `SUPABASE_DB_URL` | URI de conexión a PostgreSQL de Supabase. Use la **Session pooler** (IPv4): `postgresql://postgres.<ref>:<contraseña>@aws-0-<región>.pooler.supabase.com:5432/postgres?sslmode=require`. Está en Supabase → **Connect** → *Session pooler*. |
| `SUPABASE_URL` | `https://abbrstpgvhelhiriulrh.supabase.co` |
| `SUPABASE_SERVICE_ROLE_KEY` | La clave `service_role` del proyecto (Supabase → Settings → API). |
| `BACKUP_ENCRYPTION_KEY` | Frase larga y aleatoria, por ejemplo `openssl rand -base64 32`. **Guárdela en un gestor de contraseñas**: sin ella los respaldos no se pueden descifrar. |

> La contraseña de la base de datos en `SUPABASE_DB_URL` debe ir
> codificada si tiene caracteres especiales. Si cambia la contraseña de
> Postgres, actualice este secreto.

### 3. Probar

En GitHub → **Actions → Database Backup → Run workflow**. Debe aparecer
una ejecución verde y, en Supabase → **Storage → backups**, dos archivos
nuevos (`.dump.enc` y `.dump.enc.sha256`).

## Restauración (procedimiento recomendado)

Haga una prueba de restauración periódica (por ejemplo, una vez al mes)
en un proyecto Supabase **nuevo/aislado**, nunca directamente sobre
producción.

1. Descargue el respaldo más reciente y su `.sha256` desde Supabase →
   **Storage → backups** (o con la API de Storage usando `service_role`).
2. Verifique la integridad:

   ```bash
   sha256sum -c nexus-crm-YYYYMMDDTHHMMSSZ.dump.enc.sha256
   ```

3. Descifre (misma variable que en el respaldo):

   ```bash
   export BACKUP_ENCRYPTION_KEY="..."
   openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 \
     -in nexus-crm-YYYYMMDDTHHMMSSZ.dump.enc \
     -out backup.dump \
     -pass env:BACKUP_ENCRYPTION_KEY
   ```

4. Compruebe que el volcado es legible:

   ```bash
   pg_restore --list backup.dump | head -n 30
   ```

5. Restaure en el destino. Dos variantes habituales:

   - **Solo el esquema de la aplicación (`public`)** en un proyecto
     Supabase nuevo (lo más seguro para recuperar datos del CRM):

     ```bash
     pg_restore --no-owner --no-privileges --clean --if-exists \
       --schema=public \
       --dbname "$TARGET_DB_URL" backup.dump
     ```

   - **Restauración completa** en un PostgreSQL/Supabase limpio:

     ```bash
     pg_restore --no-owner --no-privileges --clean --if-exists \
       --dbname "$TARGET_DB_URL" backup.dump
     ```

   El volcado incluye los objetos y datos de los esquemas que el rol
   `postgres` puede leer (incluido `public`). En un Supabase nuevo, los
   esquemas internos (`auth`, `storage`, `extensions`) ya existen; si
   aparecen errores en esos esquemas, use la restauración por esquema
   (`--schema=public`) y vuelva a crear usuarios/ajustes de Auth aparte.

6. Tras restaurar, verifique el login, los datos de `/cobranza`, las
   políticas RLS y las funciones; luego ejecute `ANALYZE`.

## Consideraciones

- **Costo**: el bucket privado de Supabase y GitHub Actions (repositorio
  privado incluido en el plan gratuito con límite mensual de minutos)
  no agregan costo. 30 días de volcados cifrados suelen ocupar muy poco.
- **Si se pierde `BACKUP_ENCRYPTION_KEY`**, los respaldos son
  irrecuperables. Cambiarla obliga a conservar la clave anterior hasta
  que expire el último respaldo cifrado con ella.
- **Bucket**: manténgalo privado y sin políticas públicas. Solo el
  `service_role` (script/CLI) debe leerlo.
- **Restauración de prueba**: mientras no se haya ejecutado una
  restauración real en un proyecto aislado, no se puede afirmar que el
  respaldo sea recuperable; hágala como parte de la puesta en marcha.
