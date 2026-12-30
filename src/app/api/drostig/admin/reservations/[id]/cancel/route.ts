// ============================================================
// POST /api/drostig/admin/reservations/[id]/cancel
//
// Cancelación manual de una reserva por el Admin (nunca automática).
// Si estaba RESERVED, el RPC libera el stock reservado mediante
// pos_release_reserved_stock. Exige resolución REFUND/STORE_CREDIT/OTHER.
// ============================================================

import { NextResponse } from "next/server";

import {
  adminErrorResponse,
  requireDrostigAdmin,
} from "@/lib/drostig/admin-server";
import { isReservationResolution } from "@/lib/drostig/admin";

export const runtime = "nodejs";

interface CancelBody {
  resolution?: unknown;
  note?: unknown;
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { admin } = await requireDrostigAdmin();
    const { id } = await params;

    const body = (await request.json().catch(() => null)) as CancelBody | null;
    const resolution = body?.resolution;
    if (!isReservationResolution(resolution)) {
      return NextResponse.json(
        { error: "Resolución inválida: use REFUND, STORE_CREDIT u OTHER." },
        { status: 400 },
      );
    }
    const note =
      typeof body?.note === "string" ? body.note.trim().slice(0, 500) : null;

    const { data, error } = await admin.rpc("mkt_admin_cancel_reservation", {
      p_reservation_id: id,
      p_resolution: resolution,
      p_note: note || null,
    });
    if (error) throw error;

    return NextResponse.json({ ok: true, result: data });
  } catch (error) {
    const mapped = adminErrorResponse(error);
    return NextResponse.json(
      { error: mapped.error },
      { status: mapped.status },
    );
  }
}
