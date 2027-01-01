import { NextResponse } from "next/server";

import { rateLimitResponse, RATE_LIMITS } from "@/lib/rate-limit";
import { checkDistributedRateLimit } from "@/lib/rate-limit-distributed";
import { bookingNoteError } from "@/lib/collections/booking";
import { isValidPortalToken } from "@/lib/collections/portal";
import { publicAnonClient } from "@/lib/supabase/public";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = {
  "Cache-Control": "no-store, max-age=0",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow",
};

function jsonError(error: string, status: number, reason?: string) {
  return NextResponse.json(
    { ok: false, reason: reason ?? "server_error", error },
    { status, headers: NO_STORE }
  );
}

function portalFailure(error: { code?: string; message?: string }) {
  const missing =
    error.code === "42P01" ||
    error.code === "PGRST202" ||
    error.code === "PGRST205";
  console.error("[portal] agenda:", error.code, error.message);
  return missing
    ? jsonError("La agenda todavía no está habilitada.", 503, "unavailable")
    : jsonError("No pudimos cargar la agenda.", 500, "server_error");
}

/**
 * GET /api/public/portal/[token]/cita
 *
 * Turnos libres de los próximos 7 días y, si ya hay una cita abierta,
 * esa cita. La RPC valida el token; aquí no se recibe `debtor_id`.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ token: string }> }
) {
  const forwarded = request.headers.get("x-forwarded-for") ?? "";
  const ip = forwarded.split(",")[0]?.trim() || "unknown";
  const limited = await checkDistributedRateLimit(`portal-cita:${ip}`, RATE_LIMITS.publicPortal);
  if (!limited.success) return rateLimitResponse(limited);

  const { token } = await params;
  const cleanToken = (token ?? "").trim();
  if (!isValidPortalToken(cleanToken)) {
    return jsonError("Este enlace no está disponible.", 404, "not_found");
  }

  try {
    const supabase = publicAnonClient();
    const { data, error } = await supabase.rpc(
      "collection_portal_booking_options",
      { p_token: cleanToken }
    );

    if (error) return portalFailure(error);

    const payload = (data ?? {}) as {
      ok?: boolean;
      reason?: string;
    };

    if (!payload.ok) {
      const reason = payload.reason ?? "not_found";
      const status = reason === "not_found" ? 404 : 410;
      return jsonError("Este enlace no está disponible.", status, reason);
    }

    return NextResponse.json(data, { headers: NO_STORE });
  } catch (err) {
    console.error("[portal] unexpected agenda error:", err);
    return jsonError("No pudimos cargar la agenda.", 500, "server_error");
  }
}

/**
 * POST /api/public/portal/[token]/cita
 *
 * Reserva un turno. La RPC revalida token, horario, anticipación y
 * choque de agenda: el navegador no es la ley.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ token: string }> }
) {
  const forwarded = request.headers.get("x-forwarded-for") ?? "";
  const ip = forwarded.split(",")[0]?.trim() || "unknown";
  const limited = await checkDistributedRateLimit(
    `portal-cita-book:${ip}`,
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
  if (!body) return jsonError("Solicitud inválida.", 400, "invalid_slot");

  // Honeypot: los bots rellenan un campo que el formulario deja oculto.
  if (typeof body.website === "string" && body.website.trim()) {
    return NextResponse.json({ ok: true }, { headers: NO_STORE });
  }

  const scheduledAt =
    typeof body.scheduled_at === "string" ? body.scheduled_at.trim() : "";
  const when = new Date(scheduledAt);
  if (!scheduledAt || Number.isNaN(when.getTime())) {
    return jsonError(
      "Elige uno de los horarios disponibles.",
      400,
      "invalid_slot"
    );
  }

  const note = typeof body.note === "string" ? body.note : "";
  const noteError = bookingNoteError(note);
  if (noteError) return jsonError(noteError, 400, "invalid_slot");

  try {
    const supabase = publicAnonClient();
    const { data, error } = await supabase.rpc("collection_portal_book_call", {
      p_token: cleanToken,
      p_scheduled_at: when.toISOString(),
      p_note: note || null,
      p_ip: ip,
      p_user_agent: request.headers.get("user-agent") ?? null,
    });

    if (error) return portalFailure(error);

    const payload = (data ?? {}) as { ok?: boolean; reason?: string };

    if (!payload.ok) {
      switch (payload.reason) {
        case "revoked":
        case "expired":
          return jsonError(
            "Este enlace ya no está disponible. Pídele uno nuevo a tu asesor.",
            410,
            payload.reason
          );
        case "disabled":
          return jsonError(
            "La agenda no está disponible en este momento. Escríbele a tu asesor.",
            409,
            "disabled"
          );
        case "past":
          return jsonError(
            "Ese horario ya pasó. Elige uno más lejano.",
            409,
            "past"
          );
        case "taken":
          return jsonError(
            "Alguien tomó ese horario. Elige otro, por favor.",
            409,
            "taken"
          );
        case "not_found":
          return jsonError(
            "Este acuerdo no está disponible.",
            404,
            "not_found"
          );
        case "invalid_slot":
        default:
          return jsonError(
            "Elige uno de los horarios disponibles.",
            400,
            "invalid_slot"
          );
      }
    }

    return NextResponse.json(data, { headers: NO_STORE });
  } catch (err) {
    console.error("[portal] unexpected booking error:", err);
    return jsonError("No pudimos registrar la cita.", 500, "server_error");
  }
}
