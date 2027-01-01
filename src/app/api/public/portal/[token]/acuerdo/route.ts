import { NextResponse } from "next/server";

import { rateLimitResponse, RATE_LIMITS } from "@/lib/rate-limit";
import { checkDistributedRateLimit } from "@/lib/rate-limit-distributed";
import {
  isValidPortalToken,
  normalizeSignerName,
  signerNameError,
} from "@/lib/collections/portal";
import { publicAnonClient } from "@/lib/supabase/public";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const NO_STORE = {
  "Cache-Control": "no-store, max-age=0",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow",
};

function jsonError(error: string, status: number) {
  return NextResponse.json({ ok: false, error }, { status, headers: NO_STORE });
}

/**
 * POST /api/public/portal/[token]/acuerdo
 *
 * El deudor acepta una PTP. La RPC valida que la promesa pertenezca al
 * deudor dueño del token, congela el texto, calcula su SHA-256 y guarda
 * nombre, fecha, IP y user-agent. No hay sesión ni cookie: el token es
 * la única credencial.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ token: string }> }
) {
  const forwarded = request.headers.get("x-forwarded-for") ?? "";
  const ip = forwarded.split(",")[0]?.trim() || "unknown";
  const limited = await checkDistributedRateLimit(
    `portal-acuerdo:${ip}`,
    RATE_LIMITS.publicPortalAgreement
  );
  if (!limited.success) return rateLimitResponse(limited);

  const { token } = await params;
  const cleanToken = (token ?? "").trim();
  if (!isValidPortalToken(cleanToken)) {
    return jsonError("Este enlace no está disponible.", 404);
  }

  const body = (await request.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;
  if (!body) return jsonError("Solicitud inválida.", 400);

  // Honeypot: los bots rellenan un campo que el formulario deja oculto.
  if (typeof body.website === "string" && body.website.trim()) {
    return NextResponse.json({ ok: true }, { headers: NO_STORE });
  }

  const promiseId =
    typeof body.promise_id === "string" ? body.promise_id.trim() : "";
  if (!UUID_RE.test(promiseId)) {
    return jsonError("El acuerdo no es válido.", 400);
  }

  const signerName = normalizeSignerName(
    typeof body.signer_name === "string" ? body.signer_name : ""
  );
  const nameError = signerNameError(signerName);
  if (nameError) return jsonError(nameError, 400);

  try {
    const supabase = publicAnonClient();
    const { data, error } = await supabase.rpc(
      "collection_portal_promise_accept",
      {
        p_token: cleanToken,
        p_promise_id: promiseId,
        p_signer_name: signerName,
        p_ip: ip,
        p_user_agent: request.headers.get("user-agent") ?? null,
      }
    );

    if (error) {
      console.error("[portal] aceptar acuerdo:", error.code, error.message);
      if (
        error.code === "42P01" ||
        error.code === "PGRST202" ||
        error.code === "PGRST205"
      ) {
        return jsonError(
          "La firma de acuerdos todavía no está habilitada. Pídele a tu asesor que la active.",
          503
        );
      }
      return jsonError("No se pudo registrar la aceptación.", 500);
    }

    const payload = (data ?? {}) as {
      ok?: boolean;
      reason?: string;
      already_accepted?: boolean;
    };

    if (!payload.ok) {
      switch (payload.reason) {
        case "revoked":
        case "expired":
          return jsonError(
            "Este enlace ya no está disponible. Pídele uno nuevo a tu asesor.",
            410
          );
        case "closed":
          return jsonError("Este acuerdo ya no está abierto.", 409);
        case "past_due":
          return jsonError(
            "Este acuerdo ya venció. Pídele a tu asesor que genere uno nuevo.",
            409
          );
        case "invalid_name":
          return jsonError("Revisa el nombre con el que aceptas.", 400);
        case "not_found":
        default:
          return jsonError("Este acuerdo no está disponible.", 404);
      }
    }

    return NextResponse.json(data, { headers: NO_STORE });
  } catch (err) {
    console.error("[portal] unexpected agreement error:", err);
    return jsonError("No se pudo registrar la aceptación.", 500);
  }
}
