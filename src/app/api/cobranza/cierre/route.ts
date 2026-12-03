import { NextResponse } from "next/server";

import { requireRole, toErrorResponse } from "@/lib/auth/account";
import { loadMemberNames, type MemberNameMap } from "@/lib/account/members";
import {
  isValidIsoDate,
  operatingDayRange,
  summarizeDailyClose,
  type DailyCloseMovement,
  type DailyClosePayment,
  type DailyCloseReceipt,
} from "@/lib/collections/daily-close";
import { todayIso } from "@/lib/collections/format";

function missingColumn(code: string | undefined): boolean {
  return code === "42703" || code === "PGRST204";
}

function missingTable(code: string | undefined): boolean {
  return code === "42P01" || code === "PGRST205";
}

/**
 * GET /api/cobranza/cierre?date=YYYY-MM-DD
 *
 * Corte del día: pagos aplicados, comprobantes aprobados (con su
 * monto original en Bs), pendientes por revisar y movimientos del
 * banco. Solo lectura; no mueve saldos. Admin/owner.
 */
export async function GET(request: Request) {
  try {
    const ctx = await requireRole("admin");
    const url = new URL(request.url);
    const requested = url.searchParams.get("date")?.trim() ?? "";
    const date = isValidIsoDate(requested) ? requested : todayIso();
    const { startIso, endIso } = operatingDayRange(date);

    const [paymentsRes, pendingRes, movementsRes] = await Promise.all([
      ctx.supabase
        .from("collection_payments")
        .select(
          "id, debtor_id, installment_id, amount, paid_at, method, reference, source, created_by",
        )
        .eq("account_id", ctx.accountId)
        .eq("paid_at", date)
        .order("created_at", { ascending: true }),
      ctx.supabase
        .from("collection_receipts")
        .select("id", { count: "exact", head: true })
        .eq("account_id", ctx.accountId)
        .eq("status", "pending"),
      ctx.supabase
        .from("collection_bank_movements")
        .select("id, amount, status")
        .eq("account_id", ctx.accountId)
        .eq("movement_date", date),
    ]);

    if (paymentsRes.error) throw new Error(paymentsRes.error.message);

    // Comprobantes aprobados hoy. Si la 141 no está aplicada se
    // reintenta sin las columnas de moneda y se asume USD.
    let receiptsAvailable = true;
    let receiptRows: DailyCloseReceipt[] = [];
    const fullReceipts = await ctx.supabase
      .from("collection_receipts")
      .select(
        "id, debtor_id, amount, amount_original, currency, exchange_rate, reference, reviewed_at",
      )
      .eq("account_id", ctx.accountId)
      .eq("status", "approved")
      .gte("reviewed_at", startIso)
      .lt("reviewed_at", endIso)
      .order("reviewed_at", { ascending: true });

    if (!fullReceipts.error) {
      receiptRows = (fullReceipts.data ?? []) as DailyCloseReceipt[];
    } else if (missingColumn(fullReceipts.error.code)) {
      const legacyReceipts = await ctx.supabase
        .from("collection_receipts")
        .select("id, debtor_id, amount, reference, reviewed_at")
        .eq("account_id", ctx.accountId)
        .eq("status", "approved")
        .gte("reviewed_at", startIso)
        .lt("reviewed_at", endIso)
        .order("reviewed_at", { ascending: true });
      if (legacyReceipts.error) {
        if (missingTable(legacyReceipts.error.code)) {
          receiptsAvailable = false;
        } else {
          throw new Error(legacyReceipts.error.message);
        }
      } else {
        receiptRows = (legacyReceipts.data ?? []) as DailyCloseReceipt[];
      }
    } else if (missingTable(fullReceipts.error.code)) {
      receiptsAvailable = false;
    } else {
      throw new Error(fullReceipts.error.message);
    }

    let movementsAvailable = true;
    let movements: DailyCloseMovement[] = [];
    if (movementsRes.error) {
      if (missingTable(movementsRes.error.code)) {
        movementsAvailable = false;
      } else {
        throw new Error(movementsRes.error.message);
      }
    } else {
      movements = (movementsRes.data ?? []) as DailyCloseMovement[];
    }

    const paymentRows = (paymentsRes.data ?? []) as DailyClosePayment[];

    const debtorIds = [
      ...new Set([
        ...paymentRows.map((row) => row.debtor_id),
        ...receiptRows.map((row) => row.debtor_id),
      ]),
    ].filter(Boolean);

    const debtorNames = new Map<string, string>();
    if (debtorIds.length > 0) {
      const { data: debtors } = await ctx.supabase
        .from("collection_debtors")
        .select("id, name")
        .eq("account_id", ctx.accountId)
        .in("id", debtorIds);
      for (const debtor of debtors ?? []) {
        debtorNames.set(debtor.id as string, (debtor.name as string) ?? "Deudor");
      }
    }

    const memberNames = await loadMemberNames(ctx.supabase).catch(
      () => ({} as MemberNameMap),
    );

    const payments = paymentRows.map((row) => ({
      ...row,
      debtor_name: debtorNames.get(row.debtor_id) ?? "Deudor",
      agent_name: row.created_by ? memberNames[row.created_by] ?? null : null,
    }));
    const receipts = receiptRows.map((row) => ({
      ...row,
      debtor_name: debtorNames.get(row.debtor_id) ?? "Deudor",
    }));

    const totals = summarizeDailyClose({
      payments,
      receipts,
      movements,
      pendingReceipts: pendingRes.count ?? 0,
    });

    return NextResponse.json({
      date,
      payments,
      receipts,
      totals,
      availability: {
        receipts: receiptsAvailable,
        movements: movementsAvailable,
      },
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
