// ============================================================
// POST /api/drostig/admin/listings/[id]/publish
//
// Segunda llave de publicación (Admin). Única vía para cambiar
// is_published_admin: llama al RPC de servicio
// `mkt_admin_set_publish` con auth.uid() NULL y registra la
// bitácora en mkt_admin_reviews.
// ============================================================

import { NextResponse } from "next/server";

import {
  adminErrorResponse,
  requireDrostigAdmin,
} from "@/lib/drostig/admin-server";

export const runtime = "nodejs";

interface PublishBody {
  publish?: unknown;
  note?: unknown;
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { admin, userId } = await requireDrostigAdmin();
    const { id } = await params;

    const body = (await request.json().catch(() => null)) as PublishBody | null;
    if (!body || typeof body.publish !== "boolean") {
      return NextResponse.json(
        { error: "Indique si el listing se aprueba o se retira." },
        { status: 400 },
      );
    }
    const note =
      typeof body.note === "string" ? body.note.trim().slice(0, 500) : null;

    const { data, error } = await admin.rpc("mkt_admin_set_publish", {
      p_listing_id: id,
      p_publish: body.publish,
      p_note: note || null,
      p_reviewer_id: userId,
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
