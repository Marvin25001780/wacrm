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

/**
 * GET /api/public/portal/[token]
 *
 * Abre el portal del cliente sin sesión. La RPC
 * `collection_portal_open` recibe el token en claro, calcula su hash
 * y devuelve solo los datos del deudor dueño del enlace: nombre,
 * créditos, cuotas abiertas, pagos registrados e instrucciones de
 * pago. Nunca documento, teléfono ni correo.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ token: string }> }
) {
  const forwarded = request.headers.get("x-forwarded-for") ?? "";
  const ip = forwarded.split(",")[0]?.trim() || "unknown";
  const limited = await checkDistributedRateLimit(`portal-open:${ip}`, RATE_LIMITS.publicPortal);
  if (!limited.success) return rateLimitResponse(limited);

  const { token } = await params;
  const cleanToken = (token ?? "").trim();

  if (!isValidPortalToken(cleanToken)) {
    return NextResponse.json(
      { ok: false, reason: "not_found" },
      { status: 404, headers: NO_STORE }
    );
  }

  try {
    const supabase = publicAnonClient();
    const { data, error } = await supabase.rpc("collection_portal_open", {
      p_token: cleanToken,
    });

    if (error) {
      // 42P01/PGRST205 = migración 140 pendiente. Al deudor se le
      // responde igual que un enlace inválido para no filtrar detalles.
      console.error("[portal] open rpc:", error.message);
      return NextResponse.json(
        { ok: false, reason: "not_found" },
        { status: 404, headers: NO_STORE }
      );
    }

    const payload =
      data && typeof data === "object"
        ? (data as { ok?: boolean; reason?: string })
        : { ok: false, reason: "not_found" };

    if (!payload.ok) {
      const reason = payload.reason ?? "not_found";
      const status = reason === "not_found" ? 404 : 410;
      return NextResponse.json(
        { ok: false, reason },
        { status, headers: NO_STORE }
      );
    }

    return NextResponse.json(data, { headers: NO_STORE });
  } catch (err) {
    console.error("[portal] unexpected error:", err);
    return NextResponse.json(
      { ok: false, reason: "server_error" },
      { status: 500, headers: NO_STORE }
    );
  }
}
