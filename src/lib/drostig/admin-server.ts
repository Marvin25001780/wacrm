// ============================================================
// Drostig · contexto de servidor del Admin maestro
//
// El Admin de plataforma se autentica con su sesión normal del CRM
// (cookies de Supabase) y se autoriza por correo contra
// `DROSTIG_ADMIN_EMAILS`. Las escrituras sensibles (doble llave de
// publicación, alertas de SLA, cancelación de reservas, KYC) se
// hacen con el cliente service_role contra RPCs que exigen
// auth.uid() IS NULL.
// ============================================================

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import { createClient as createServerClient } from "@/lib/supabase/server";
import { isDrostigAdminEmail } from "./admin";

export class DrostigAdminAuthError extends Error {
  readonly status: 401 | 403;
  constructor(status: 401 | 403, message: string) {
    super(message);
    this.status = status;
    this.name = "DrostigAdminAuthError";
  }
}

let serviceClient: SupabaseClient | null = null;

export function drostigServiceClient(): SupabaseClient {
  if (!serviceClient) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) {
      throw new Error("Faltan NEXT_PUBLIC_SUPABASE_URL o SUPABASE_SERVICE_ROLE_KEY");
    }
    serviceClient = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return serviceClient;
}

export async function requireDrostigAdmin(): Promise<{
  userId: string;
  email: string;
  admin: SupabaseClient;
}> {
  const supabase = await createServerClient();
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();

  if (error || !user) {
    throw new DrostigAdminAuthError(
      401,
      "Inicie sesión para entrar al panel de Admin de Drostig.",
    );
  }

  const email = (user.email ?? "").trim();
  if (!isDrostigAdminEmail(email)) {
    throw new DrostigAdminAuthError(
      403,
      "Su correo no está autorizado como Admin de Drostig.",
    );
  }

  return { userId: user.id, email, admin: drostigServiceClient() };
}

interface PostgrestLikeError {
  code?: string | null;
  message?: string | null;
}

export function adminErrorResponse(
  error: unknown,
  fallback = "No se pudo completar la operación.",
): { status: number; error: string } {
  if (error instanceof DrostigAdminAuthError) {
    return { status: error.status, error: error.message };
  }
  const pg = error as PostgrestLikeError | null;
  if (pg && typeof pg === "object") {
    if (pg.code === "42501") {
      return { status: 403, error: pg.message ?? "No autorizado." };
    }
    if (pg.code === "P0001" || pg.code === "22023" || pg.code === "22P02") {
      return { status: 400, error: pg.message ?? fallback };
    }
    if (pg.message) {
      console.error("[drostig-admin] error:", pg.code, pg.message);
      return { status: 500, error: pg.message };
    }
  }
  console.error("[drostig-admin] unexpected error:", error);
  return { status: 500, error: fallback };
}
