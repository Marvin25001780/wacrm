// ============================================================
// POST /api/drostig/admin/reservations/flag-overdue
//
// Marca las reservas PENDING que pasaron su SLA de 15 min para que
// el Admin las vea alertadas. No cancela ni libera stock: la
// decisión sigue siendo humana.
// ============================================================

import { NextResponse } from "next/server";

import {
  adminErrorResponse,
  requireDrostigAdmin,
} from "@/lib/drostig/admin-server";

export const runtime = "nodejs";

export async function POST() {
  try {
    const { admin } = await requireDrostigAdmin();
    const { data, error } = await admin.rpc("mkt_flag_overdue_reservations");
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
