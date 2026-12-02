import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";

import { requireRole, toErrorResponse } from "@/lib/auth/account";

interface MovementToApprove {
  id: string;
  receipt_id: string | null;
  bank: string | null;
  movement_date: string;
}

/**
 * POST /api/cobranza/conciliacion/approve
 *
 * Aprueba en lote los movimientos que quedaron "matched". Cada
 * aprobación llama a `collection_receipt_review`, la misma función que
 * usa la bandeja de comprobantes: aplica el pago a las cuotas abiertas
 * del deudor y deja el comprobante aprobado. Si un movimiento falla,
 * se marca "error" con el motivo y el resto continúa.
 *
 * Body: { movement_ids: string[] }  o  { all: true }
 */
export async function POST(request: Request) {
  try {
    const ctx = await requireRole("admin");
    const body = (await request.json().catch(() => null)) as
      | { movement_ids?: unknown; all?: unknown }
      | null;

    if (!body || typeof body !== "object") {
      return NextResponse.json(
        { error: "Cuerpo de la solicitud inválido." },
        { status: 400 }
      );
    }

    let ids: string[] = [];
    if (Array.isArray(body.movement_ids)) {
      ids = body.movement_ids
        .filter((value): value is string => typeof value === "string" && isUuid(value))
        .slice(0, 200);
    } else if (body.all === true) {
      const { data, error } = await ctx.supabase
        .from("collection_bank_movements")
        .select("id")
        .eq("account_id", ctx.accountId)
        .eq("status", "matched")
        .limit(500);

      if (error) {
        if (isMissingTable(error.code)) return migrationPending();
        throw new Error(error.message);
      }
      ids = (data ?? []).map((row) => row.id as string);
    }

    if (ids.length === 0) {
      return NextResponse.json({ approved: 0, failed: 0, errors: [] });
    }

    const { data: movements, error } = await ctx.supabase
      .from("collection_bank_movements")
      .select("id, receipt_id, bank, movement_date")
      .eq("account_id", ctx.accountId)
      .in("id", ids)
      .eq("status", "matched");

    if (error) {
      if (isMissingTable(error.code)) return migrationPending();
      throw new Error(error.message);
    }

    const rows = (movements ?? []) as MovementToApprove[];
    const failures: { id: string; error: string }[] = [];
    let approved = 0;

    for (let index = 0; index < rows.length; index += 10) {
      const chunk = rows.slice(index, index + 10);

      await Promise.all(
        chunk.map(async (movement) => {
          if (!movement.receipt_id) {
            await markError(ctx.supabase, movement.id, "El movimiento no tiene comprobante vinculado.");
            failures.push({ id: movement.id, error: "Sin comprobante vinculado." });
            return;
          }

          const note = [
            "Conciliación bancaria",
            movement.bank,
            movement.movement_date,
          ]
            .filter(Boolean)
            .join(" · ");

          const { error: reviewError } = await ctx.supabase.rpc(
            "collection_receipt_review",
            {
              p_receipt_id: movement.receipt_id,
              p_decision: "approve",
              p_installment_id: null,
              p_notes: note,
            }
          );

          if (reviewError) {
            await markError(ctx.supabase, movement.id, reviewError.message);
            failures.push({ id: movement.id, error: reviewError.message });
            return;
          }

          const { error: updateError } = await ctx.supabase
            .from("collection_bank_movements")
            .update({ status: "approved", note: null })
            .eq("id", movement.id)
            .eq("account_id", ctx.accountId);

          if (updateError) {
            failures.push({ id: movement.id, error: updateError.message });
            return;
          }

          approved += 1;
        })
      );
    }

    return NextResponse.json({
      approved,
      failed: failures.length,
      errors: failures.slice(0, 10),
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

async function markError(
  supabase: SupabaseClient,
  movementId: string,
  message: string
) {
  await supabase
    .from("collection_bank_movements")
    .update({ status: "error", note: message.slice(0, 500) })
    .eq("id", movementId);
}

function migrationPending() {
  return NextResponse.json(
    {
      error:
        "Falta aplicar la migración 139_collection_bank_reconciliation.sql para usar la conciliación bancaria.",
      migration: "139",
    },
    { status: 409 }
  );
}

function isMissingTable(code?: string): boolean {
  return code === "42P01" || code === "PGRST205";
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    value.trim()
  );
}
