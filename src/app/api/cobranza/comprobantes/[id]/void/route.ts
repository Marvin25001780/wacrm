import { NextResponse } from "next/server";

import { requireRole, toErrorResponse } from "@/lib/auth/account";
import { normalizeVoidReason } from "@/lib/collections/corrections";
import { rateLimitResponse, RATE_LIMITS } from "@/lib/rate-limit";
import { checkDistributedRateLimit } from "@/lib/rate-limit-distributed";

function migrationPending() {
  return NextResponse.json(
    {
      error:
        "Falta aplicar la migración 142. Ejecuta PROD_UPDATE_142.sql en Supabase.",
      migration: "142",
    },
    { status: 409 },
  );
}

/**
 * POST /api/cobranza/comprobantes/[id]/void
 *
 * Anula un comprobante aprobado: revierte los pagos que aplicó, marca
 * el comprobante como `voided` con su motivo y deja el snapshot en la
 * bitácora. Solo admin/owner.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const ctx = await requireRole("admin");

    const limited = await checkDistributedRateLimit(
      `receipt-void:${ctx.userId}`,
      RATE_LIMITS.adminAction,
    );
    if (!limited.success) return rateLimitResponse(limited);

    const { id } = await params;
    if (!id) {
      return NextResponse.json(
        { error: "Falta el comprobante." },
        { status: 400 },
      );
    }

    const body = (await request.json().catch(() => ({}))) as {
      reason?: unknown;
    };
    const reason =
      typeof body.reason === "string" ? normalizeVoidReason(body.reason) : null;
    if (!reason) {
      return NextResponse.json(
        { error: "Escribe el motivo de la anulación (mínimo 5 caracteres)." },
        { status: 400 },
      );
    }

    const { data, error } = await ctx.supabase.rpc("collection_receipt_void", {
      p_receipt_id: id,
      p_reason: reason,
    });

    if (error) {
      console.error("[comprobantes/void]", error.code, error.message);
      if (error.code === "22023") {
        return NextResponse.json({ error: error.message }, { status: 400 });
      }
      if (error.code === "42501") {
        return NextResponse.json({ error: error.message }, { status: 403 });
      }
      if (error.code === "P0002") {
        return NextResponse.json({ error: error.message }, { status: 404 });
      }
      if (
        error.code === "PGRST202" ||
        error.code === "42883" ||
        error.message.includes("Could not find the function")
      ) {
        return migrationPending();
      }
      throw new Error(error.message);
    }

    return NextResponse.json({ result: data });
  } catch (err) {
    return toErrorResponse(err);
  }
}
