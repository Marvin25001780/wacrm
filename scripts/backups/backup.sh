#!/usr/bin/env bash
# ============================================================
# Respaldo cifrado de la base de datos del CRM → Supabase Storage
#
# Requiere:
#   SUPABASE_DB_URL             URI de conexión PostgreSQL (session pooler o directa)
#   SUPABASE_URL                https://<ref>.supabase.co
#   SUPABASE_SERVICE_ROLE_KEY   service_role (solo se usa server-side)
#   BACKUP_ENCRYPTION_KEY       frase larga; sin ella los respaldos no se recuperan
# Opcionales:
#   BACKUP_BUCKET               bucket privado (por defecto: backups)
#   BACKUP_RETENTION_DAYS       días a conservar (por defecto: 30)
#   PG_IMAGE                    imagen de pg_dump si hay Docker (por defecto: postgres:17-alpine)
#
# El volcado se hace con pg_dump en formato custom, se cifra con
# AES-256-CBC + PBKDF2 y se sube por TUS (resumable) al bucket
# privado. El bucket se crea en la migración 166_backup_bucket.sql.
# ============================================================

set -Eeuo pipefail

log() {
  printf '[backup] %s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"
}

die() {
  printf '[backup] ERROR: %s\n' "$*" >&2
  exit 1
}

require_env() {
  local name="$1"
  if [[ -z "${!name:-}" ]]; then
    die "Falta la variable de entorno $name"
  fi
}

for name in SUPABASE_DB_URL SUPABASE_URL SUPABASE_SERVICE_ROLE_KEY BACKUP_ENCRYPTION_KEY; do
  require_env "$name"
done

SUPABASE_URL="${SUPABASE_URL%/}"
BUCKET="${BACKUP_BUCKET:-backups}"
RETENTION="${BACKUP_RETENTION_DAYS:-30}"
PG_IMAGE="${PG_IMAGE:-postgres:17-alpine}"

[[ "$RETENTION" =~ ^[0-9]+$ && "$RETENTION" -ge 1 ]] \
  || die "BACKUP_RETENTION_DAYS debe ser un entero mayor o igual a 1"

for cmd in curl openssl jq sha256sum base64; do
  command -v "$cmd" >/dev/null 2>&1 || die "Falta el comando requerido: $cmd"
done

WORK_DIR="$(mktemp -d)"
cleanup() {
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
FILE_NAME="nexus-crm-${STAMP}.dump.enc"
OUT_FILE="$WORK_DIR/$FILE_NAME"
DUMP_RAW="$WORK_DIR/dump.pgc"

# ------------------------------------------------------------
# 1. Volcado
# ------------------------------------------------------------
log "Generando volcado con pg_dump (${PG_IMAGE})…"
if command -v docker >/dev/null 2>&1; then
  # Usamos una imagen con el pg_dump más reciente para que pueda
  # leer servidores Supabase de versiones anteriores (15/16/17).
  docker run --rm "$PG_IMAGE" \
    pg_dump "$SUPABASE_DB_URL" \
    --format=custom --no-owner --no-privileges --compress=9 \
    > "$DUMP_RAW"
else
  if ! command -v pg_dump >/dev/null 2>&1; then
    die "Se requiere Docker o un cliente PostgreSQL (pg_dump)."
  fi
  pg_dump "$SUPABASE_DB_URL" \
    --format=custom --no-owner --no-privileges --compress=9 \
    > "$DUMP_RAW"
fi
[[ -s "$DUMP_RAW" ]] || die "pg_dump generó un archivo vacío."
log "Volcado generado ($(wc -c < "$DUMP_RAW" | tr -d '[:space:]') bytes sin cifrar)."

# ------------------------------------------------------------
# 2. Cifrado en cliente
# ------------------------------------------------------------
log "Cifrando respaldo (AES-256-CBC + PBKDF2)…"
openssl enc -aes-256-cbc -salt -pbkdf2 -iter 200000 \
  -pass env:BACKUP_ENCRYPTION_KEY \
  -in "$DUMP_RAW" -out "$OUT_FILE"
rm -f "$DUMP_RAW"
[[ -s "$OUT_FILE" ]] || die "El archivo cifrado quedó vacío."

(cd "$WORK_DIR" && sha256sum "$FILE_NAME" > "$FILE_NAME.sha256")

# ------------------------------------------------------------
# Subida resumible (TUS) al bucket privado
# ------------------------------------------------------------
upload_object() {
  local local_file="$1"
  local object_name="$2"
  local content_type="${3:-application/octet-stream}"
  local size metadata location upload_url offset chunk_size chunk_file
  local headers_file response_file http_code chunk_len next_offset

  size="$(wc -c < "$local_file" | tr -d '[:space:]')"
  metadata="bucketName $(printf '%s' "$BUCKET" | base64 | tr -d '\n'),objectName $(printf '%s' "$object_name" | base64 | tr -d '\n'),contentType $(printf '%s' "$content_type" | base64 | tr -d '\n')"

  headers_file="$WORK_DIR/upload-headers.txt"
  response_file="$WORK_DIR/upload-response.txt"

  http_code="$(curl -sS -o "$response_file" -D "$headers_file" -w '%{http_code}' \
    -X POST "$SUPABASE_URL/storage/v1/upload/resumable" \
    -H "Authorization: Bearer $SUPABASE_SERVICE_ROLE_KEY" \
    -H "apikey: $SUPABASE_SERVICE_ROLE_KEY" \
    -H "Tus-Resumable: 1.0.0" \
    -H "Upload-Length: $size" \
    -H "Upload-Metadata: $metadata" \
    -H "x-upsert: false" \
    -H "Content-Type: application/octet-stream")"
  if [[ "$http_code" != "201" ]]; then
    log "Respuesta de Storage ($http_code): $(head -c 500 "$response_file")"
    die "No se pudo iniciar la subida de $object_name"
  fi

  location="$(grep -i '^location:' "$headers_file" | tail -n 1 \
    | sed 's/^[Ll]ocation:[[:space:]]*//' | tr -d '\r')"
  [[ -n "$location" ]] || die "Storage no devolvió el encabezado Location."

  # Normalizamos Location: puede ser relativo o venir con un host
  # interno; conservamos solo la ruta y la colgamos de SUPABASE_URL.
  if [[ "$location" == http://* || "$location" == https://* ]]; then
    upload_url="$SUPABASE_URL$(printf '%s' "$location" | sed -E 's#^https?://[^/]+##')"
  else
    upload_url="$SUPABASE_URL/${location#/}"
  fi

  offset=0
  chunk_size=$((5 * 1024 * 1024))
  chunk_file="$WORK_DIR/chunk.bin"
  while (( offset < size )); do
    tail -c +$((offset + 1)) "$local_file" | head -c "$chunk_size" > "$chunk_file" || true
    chunk_len="$(wc -c < "$chunk_file" | tr -d '[:space:]')"
    [[ "$chunk_len" -gt 0 ]] || die "No se pudo leer el bloque en offset $offset de $object_name"

    http_code="$(curl -sS -o "$response_file" -D "$headers_file" -w '%{http_code}' \
      -X PATCH "$upload_url" \
      -H "Authorization: Bearer $SUPABASE_SERVICE_ROLE_KEY" \
      -H "apikey: $SUPABASE_SERVICE_ROLE_KEY" \
      -H "Tus-Resumable: 1.0.0" \
      -H "Upload-Offset: $offset" \
      -H "Content-Type: application/offset+octet-stream" \
      -H "Content-Length: $chunk_len" \
      --data-binary "@$chunk_file")"
    if [[ "$http_code" != "204" && "$http_code" != "200" ]]; then
      log "Respuesta de Storage ($http_code): $(head -c 500 "$response_file")"
      die "Falló la subida de $object_name en offset $offset"
    fi

    next_offset="$(grep -i '^upload-offset:' "$headers_file" | tail -n 1 \
      | sed 's/^[Uu]pload-[Oo]ffset:[[:space:]]*//' | tr -d '\r' || true)"
    if [[ -n "$next_offset" ]]; then
      offset="$next_offset"
    else
      offset=$((offset + chunk_len))
    fi
  done
  rm -f "$chunk_file"
  log "Subido $object_name ($size bytes) a $BUCKET/."
}

log "Subiendo respaldo a Supabase Storage (bucket $BUCKET)…"
upload_object "$OUT_FILE" "$FILE_NAME" "application/octet-stream"
upload_object "$WORK_DIR/$FILE_NAME.sha256" "$FILE_NAME.sha256" "text/plain"

# ------------------------------------------------------------
# 3. Retención
# ------------------------------------------------------------
prune_old_backups() {
  local cutoff list_json names_to_delete count http_code

  # Los nombres usan UTC fijo YYYYMMDDTHHMMSSZ: la comparación
  # lexicográfica coincide con el orden cronológico.
  cutoff="$(date -u -d "-${RETENTION} days" +%Y%m%dT%H%M%SZ)"
  list_json="$WORK_DIR/list.json"

  http_code="$(curl -sS -o "$list_json" -w '%{http_code}' \
    -X POST "$SUPABASE_URL/storage/v1/object/list/$BUCKET" \
    -H "Authorization: Bearer $SUPABASE_SERVICE_ROLE_KEY" \
    -H "apikey: $SUPABASE_SERVICE_ROLE_KEY" \
    -H "Content-Type: application/json" \
    --data '{"prefix":"","limit":1000,"offset":0,"sortBy":{"column":"name","order":"asc"}}')"
  if [[ "$http_code" != "200" ]]; then
    log "No se pudo listar el bucket ($http_code): $(head -c 500 "$list_json")"
    exit 1
  fi

  names_to_delete="$(jq -c --arg cutoff "$cutoff" '
    [ .[]
      | select(.id != null)
      | .name
      | select(test("^nexus-crm-[0-9]{8}T[0-9]{6}Z\\.dump\\.enc(\\.sha256)?$"))
      | . as $name
      | ($name | capture("^nexus-crm-(?<stamp>[0-9]{8}T[0-9]{6}Z)").stamp) as $stamp
      | select($stamp < $cutoff)
      | $name
    ]' "$list_json")"

  count="$(printf '%s' "$names_to_delete" | jq 'length')"
  if [[ "$count" -eq 0 ]]; then
    log "Retención: no hay archivos con más de ${RETENTION} días."
    return 0
  fi

  log "Retención: eliminando $count archivo(s) anteriores a $cutoff (${RETENTION} días)…"
  http_code="$(curl -sS -o "$WORK_DIR/delete.json" -w '%{http_code}' \
    -X DELETE "$SUPABASE_URL/storage/v1/object/$BUCKET" \
    -H "Authorization: Bearer $SUPABASE_SERVICE_ROLE_KEY" \
    -H "apikey: $SUPABASE_SERVICE_ROLE_KEY" \
    -H "Content-Type: application/json" \
    --data "$(jq -cn --argjson names "$names_to_delete" '{prefixes: $names}')")"
  if [[ "$http_code" != "200" ]]; then
    log "No se pudieron borrar respaldos antiguos ($http_code): $(head -c 500 "$WORK_DIR/delete.json")"
    exit 1
  fi
  log "Retención aplicada."
}

prune_old_backups

log "Respaldo completado: $FILE_NAME"
