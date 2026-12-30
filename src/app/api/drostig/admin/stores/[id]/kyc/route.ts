// ============================================================
// POST /api/drostig/admin/stores/[id]/kyc
//
// Verificación KYC de una tienda por el Admin de plataforma:
// cambia kyc_status a verified/rejected, sella reviewed_by/at y
// replica la decisión sobre los documentos KYC cargados.
// La tienda no puede mover su propio KYC desde el RLS.
// ============================================================

import { NextResponse } from "next/server";

import {
  adminErrorResponse,
  requireDrostigAdmin,
} from "@/lib/drostig/admin-server";
import { isKycDecision } from "@/lib/drostig/admin";

export const runtime = "nodejs";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { admin, userId } = await requireDrostigAdmin();
    const { id } = await params;

    const body = (await request.json().catch(() => null)) as {
      status?: unknown;
    } | null;
    if (!isKycDecision(body?.status)) {
      return NextResponse.json(
        { error: "Decisión KYC inválida: use verified o rejected." },
        { status: 400 },
      );
    }
    const status = body.status;
    const now = new Date().toISOString();

    const { data: store, error: storeError } = await admin
      .from("mkt_stores")
      .update({
        kyc_status: status,
        kyc_reviewed_at: now,
        kyc_reviewed_by: userId,
      })
      .eq("id", id)
      .select("id,kyc_status")
      .single();
    if (storeError) throw storeError;

    const docStatus = status === "verified" ? "approved" : "rejected";
    const { error: docsError } = await admin
      .from("mkt_store_kyc_documents")
      .update({
        status: docStatus,
        reviewed_at: now,
        reviewed_by: userId,
      })
      .eq("store_id", id);
    if (docsError) throw docsError;

    return NextResponse.json({ ok: true, store });
  } catch (error) {
    const mapped = adminErrorResponse(error);
    return NextResponse.json(
      { error: mapped.error },
      { status: mapped.status },
    );
  }
}
