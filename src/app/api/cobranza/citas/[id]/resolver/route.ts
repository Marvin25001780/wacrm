import { NextResponse } from "next/server";

import { requireRole, toErrorResponse } from "@/lib/auth/account";

const VALID_STATUSES = ["completed", "no_show", "cancelled"] as const;

/**
 * POST /api/cobranza/citas/[id]/resolver
 *
 * El equipo cierra una cita. La RPC de la 147 decide quién puede
 * hacerlo (miembro con rol agent) y en qué estado estaba.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requireRole("agent");
    const { id } = await params;
    const body = (await request.json().catch(() => ({}))) as {
      status?: string;
    };

    if (
      !body.status ||
      !VALID_STATUSES.includes(body.status as (typeof VALID_STATUSES)[number])
    ) {
      return NextResponse.json(
        { error: "Estado de cita inválido." },
        { status: 400 }
      );
    }

    const { data, error } = await ctx.supabase.rpc(
      "collection_resolve_call_booking",
      { p_booking_id: id, p_status: body.status }
    );

    if (error) {
      return NextResponse.json(
        { error: error.message },
        { status: statusForError(error.code) }
      );
    }

    return NextResponse.json({ booking: data });
  } catch (error) {
    return toErrorResponse(error);
  }
}

function statusForError(code: string | undefined): number {
  switch (code) {
    case "42501":
      return 403;
    case "P0002":
      return 404;
    case "P0001":
      return 409;
    case "22023":
      return 400;
    default:
      return 400;
  }
}
