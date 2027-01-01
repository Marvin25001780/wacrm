import { NextResponse } from "next/server";

import { rateLimitResponse, RATE_LIMITS } from "@/lib/rate-limit";
import { checkDistributedRateLimit } from "@/lib/rate-limit-distributed";
import { isValidPortalToken } from "@/lib/collections/portal";
import { publicAnonClient } from "@/lib/supabase/public";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = {
  "Cache-Control": "no-store, max-age=0",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow",
};

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function jsonError(error: string, status: number, reason: string) {
  return NextResponse.json(
    { ok: false, reason, error },
    { status, headers: NO_STORE }
  );
}

/**
 * POST /api/public/portal/[token]/cita/cancelar
 *
 * El deudor libera su turno. La RPC comprueba que la cita pertenezca
 * al deudor dueño del token, que siga abierta y que sea futura.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ token: string }> }
) {
  const forwarded = request.headers.get("x-forwarded-for") ?? "";
  const ip = forwarded.split(",")[0]?.trim() || "unknown";
  const limited = await checkDistributedRateLimit(
    `portal-cita-cancel:${ip}`,
    RATE_LIMITS.publicPortalBooking
  );
  if (!limited.success) return rateLimitResponse(limited);

  const { token } = await params;
  const cleanToken = (token ?? "").trim();
  if (!isValidPortalToken(cleanToken)) {
    return jsonError("Este enlace no está disponible.", 404, "not_found");
  }

  const body = (await request.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;
  const bookingId =
    body && typeof body.booking_id === "string" ? body.booking_id.trim() : "";
  if (!bookingId || !UUID_RE.test(bookingId)) {
    return jsonError("La cita no es válida.", 400, "invalid");
  }

  try {
    const supabase = publicAnonClient();
    const { data, error } = await supabase.rpc(
      "collection_portal_cancel_call",
      { p_token: cleanToken, p_booking_id: bookingId }
    );

    if (error) {
      console.error("[portal] cancelar cita:", error.code, error.message);
      const missing =
        error.code === "42P01" ||
        error.code === "PGRST202" ||
        error.code === "PGRST205";
      return missing
        ? jsonError("La agenda todavía no está habilitada.", 503, "unavailable")
        : jsonError("No pudimos cancelar la cita.", 500, "server_error");
    }

    const payload = (data ?? {}) as { ok?: boolean; reason?: string };

    if (!payload.ok) {
      switch (payload.reason) {
        case "revoked":
        case "expired":
          return jsonError(
            "Este enlace ya no está disponible.",
            410,
            payload.reason
          );
        case "closed":
          return jsonError("Esta cita ya no está abierta.", 409, "closed");
        case "past":
          return jsonError(
            "La cita ya pasó; no se puede cancelar desde aquí.",
            409,
            "past"
          );
        case "not_found":
        default:
          return jsonError("Esta cita no está disponible.", 404, "not_found");
      }
    }

    return NextResponse.json(data, { headers: NO_STORE });
  } catch (err) {
    console.error("[portal] unexpected cancel error:", err);
    return jsonError("No pudimos cancelar la cita.", 500, "server_error");
  }
}
