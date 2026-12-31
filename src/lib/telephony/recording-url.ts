// ============================================================
// Acceso a grabaciones de llamadas.
//
// El bucket `recordings` es privado: la URL pública que se guarda en
// `call_sessions.recording_url` es solo un localizador interno. Para
// escuchar, transcribir o compartir una grabación hay que firmar una
// URL temporal con el cliente de servicio (service_role), siempre
// después de validar la sesión y la pertenencia a la cuenta.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';

/** Bucket donde Egress sube las grabaciones (mismo nombre que el S3). */
export function recordingsBucket(
  env: Record<string, string | undefined> = process.env
): string {
  return env.TELEPHONY_RECORDINGS_S3_BUCKET?.trim() || 'recordings';
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function decodePath(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * Extrae la ruta del objeto dentro del bucket a partir de la URL que
 * guarda Egress / el CRM. Devuelve `null` si la URL no pertenece a
 * Supabase Storage (p. ej. un CDN externo configurado a mano).
 */
export function recordingStoragePath(
  recordingUrl: string | null | undefined,
  bucket: string = recordingsBucket()
): string | null {
  if (!recordingUrl) return null;
  const clean = recordingUrl.split('?')[0].split('#')[0];
  const re = new RegExp(
    `/storage/v1/object/(?:public/|sign/|authenticated/)?${escapeRegex(bucket)}/(.+)$`,
    'i'
  );
  const match = re.exec(clean);
  if (match?.[1]) return decodePath(match[1]);
  return null;
}

export interface SignedRecording {
  url: string | null;
  error?: string;
}

/**
 * Devuelve una URL utilizable para descargar/reproducir la grabación.
 * - Si vive en el bucket privado de Supabase: URL firmada con `ttl`.
 * - Si es una URL externa heredada (CDN/S3 público): se devuelve tal cual.
 *
 * `admin` debe ser el cliente con service_role. Nunca llames esto con
 * el cliente anónimo del navegador.
 */
export async function resolveRecordingAccessUrl(
  admin: SupabaseClient,
  recordingUrl: string | null | undefined,
  ttlSeconds = 3600,
  bucket: string = recordingsBucket()
): Promise<SignedRecording> {
  if (!recordingUrl) return { url: null };
  const path = recordingStoragePath(recordingUrl, bucket);
  if (!path) {
    if (/^https?:\/\//i.test(recordingUrl)) {
      // Compatibilidad con grabaciones antiguas en un CDN externo.
      return { url: recordingUrl };
    }
    return { url: null, error: 'La grabación no tiene una ubicación válida.' };
  }

  const { data, error } = await admin.storage
    .from(bucket)
    .createSignedUrl(path, ttlSeconds);
  if (error || !data?.signedUrl) {
    return {
      url: null,
      error: error?.message ?? 'No se pudo firmar el acceso a la grabación.',
    };
  }
  return { url: data.signedUrl };
}
