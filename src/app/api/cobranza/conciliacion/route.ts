import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";

import { requireRole, toErrorResponse } from "@/lib/auth/account";
import {
  BANK_MOVEMENT_STATUSES,
  type BankMovementStatus,
} from "@/lib/collections/bank-reconciliation";

interface MovementRow {
  id: string;
  statement_id: string;
  movement_date: string;
  reference: string | null;
  amount: number;
  currency: string;
  bank: string | null;
  description: string | null;
  status: BankMovementStatus;
  receipt_id: string | null;
  matched_receipt_ids: string[];
  note: string | null;
  created_at: string;
}

/**
 * GET /api/cobranza/conciliacion?status=matched|ambiguous|...
 *
 * Movimientos importados del banco con su comprobante vinculado y los
 * conteos por estado. Solo administradores: la conciliación aprueba
 * pagos y mueve la cartera.
 */
export async function GET(request: Request) {
  try {
    const ctx = await requireRole("admin");
    const url = new URL(request.url);
    const requested = url.searchParams.get("status")?.trim() ?? "all";
    const status: BankMovementStatus | "all" = BANK_MOVEMENT_STATUSES.includes(
      requested as BankMovementStatus
    )
      ? (requested as BankMovementStatus)
      : "all";

    let movementsQuery = ctx.supabase
      .from("collection_bank_movements")
      .select("*")
      .eq("account_id", ctx.accountId)
      .order("movement_date", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(200);
    if (status !== "all") movementsQuery = movementsQuery.eq("status", status);

    const countQueries = BANK_MOVEMENT_STATUSES.map((value) =>
      ctx.supabase
        .from("collection_bank_movements")
        .select("id", { count: "exact", head: true })
        .eq("account_id", ctx.accountId)
        .eq("status", value)
    );

    const [movementsRes, statementsRes, ...countResults] = await Promise.all([
      movementsQuery,
      ctx.supabase
        .from("collection_bank_statements")
        .select("*")
        .eq("account_id", ctx.accountId)
        .order("created_at", { ascending: false })
        .limit(10),
      ...countQueries,
    ]);

    if (movementsRes.error) {
      if (isMissingTable(movementsRes.error.code)) {
        return NextResponse.json({
          movements: [],
          statements: [],
          counts: emptyCounts(),
          migration_pending: true,
        });
      }
      throw new Error(movementsRes.error.message);
    }

    const rows = (movementsRes.data ?? []) as MovementRow[];
    const counts = emptyCounts();
    BANK_MOVEMENT_STATUSES.forEach((value, index) => {
      counts[value] = countResults[index]?.count ?? 0;
    });

    const receipts = await loadReceipts(
      ctx.supabase,
      rows.map((row) => row.receipt_id).filter((id): id is string => Boolean(id))
    );

    return NextResponse.json({
      movements: rows.map((row) => ({
        ...row,
        receipt: row.receipt_id ? receipts.get(row.receipt_id) ?? null : null,
      })),
      statements: statementsRes.data ?? [],
      counts,
      migration_pending: false,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

async function loadReceipts(supabase: SupabaseClient, ids: string[]) {
  const result = new Map<
    string,
    {
      id: string;
      debtor_name: string;
      amount: number;
      paid_at: string;
    }
  >();
  if (ids.length === 0) return result;

  const { data: receipts } = await supabase
    .from("collection_receipts")
    .select("id, debtor_id, amount, paid_at")
    .in("id", [...new Set(ids)]);

  const debtorIds = [
    ...new Set((receipts ?? []).map((row) => row.debtor_id as string)),
  ];
  const names = new Map<string, string>();
  if (debtorIds.length > 0) {
    const { data: debtors } = await supabase
      .from("collection_debtors")
      .select("id, name")
      .in("id", debtorIds);
    for (const debtor of debtors ?? []) {
      names.set(debtor.id as string, (debtor.name as string) ?? "Deudor");
    }
  }

  for (const receipt of receipts ?? []) {
    result.set(receipt.id as string, {
      id: receipt.id as string,
      debtor_name: names.get(receipt.debtor_id as string) ?? "Deudor",
      amount: Number(receipt.amount) || 0,
      paid_at: receipt.paid_at as string,
    });
  }

  return result;
}

function emptyCounts(): Record<BankMovementStatus, number> {
  return {
    pending: 0,
    matched: 0,
    ambiguous: 0,
    duplicate: 0,
    approved: 0,
    ignored: 0,
    error: 0,
  };
}

function isMissingTable(code?: string): boolean {
  return code === "42P01" || code === "PGRST205";
}
