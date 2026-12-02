import { createHash } from "node:crypto";
import { NextResponse } from "next/server";

import { requireRole, toErrorResponse } from "@/lib/auth/account";
import {
  MATCH_WINDOW_DAYS,
  bankFingerprintBase,
  matchBankMovement,
  parseBankSheet,
  type BankReceiptCandidate,
} from "@/lib/collections/bank-reconciliation";
import { parseCollectionFile } from "@/lib/collections/import/parse";

const MAX_FILE_BYTES = 10 * 1024 * 1024;

/**
 * POST /api/cobranza/conciliacion/import
 *
 * Recibe un CSV/Excel del banco, detecta fecha/referencia/monto y crea
 * los movimientos. Cada movimiento se cruza en el acto contra los
 * comprobantes pendientes del negocio: los que coinciden quedan
 * "matched" (listos para aprobar), los dudosos "ambiguous" y los ya
 * pagados "duplicate". No aprueba nada.
 */
export async function POST(request: Request) {
  try {
    const ctx = await requireRole("admin");
    const form = await request.formData().catch(() => null);
    if (!form) {
      return NextResponse.json(
        { error: "Envía el archivo como formulario multipart." },
        { status: 400 }
      );
    }

    const file = form.get("file");
    if (!(file instanceof File)) {
      return NextResponse.json(
        { error: "Falta el archivo del estado de cuenta." },
        { status: 400 }
      );
    }
    if (file.size === 0) {
      return NextResponse.json({ error: "El archivo está vacío." }, { status: 400 });
    }
    if (file.size > MAX_FILE_BYTES) {
      return NextResponse.json(
        { error: "El archivo supera el límite de 10 MB." },
        { status: 400 }
      );
    }

    const bank =
      String(form.get("bank") ?? "")
        .trim()
        .slice(0, 80) || "Banco";

    const sheet = await parseCollectionFile(
      file.name,
      await file.arrayBuffer()
    );
    const parsed = parseBankSheet(sheet.rows);

    const drafts = parsed.movements.filter(
      (movement) => movement.currency === "USD"
    );
    const skippedCurrency = parsed.movements.length - drafts.length;

    if (drafts.length === 0) {
      return NextResponse.json(
        {
          error:
            "El archivo no tiene movimientos en USD. La conciliación automática solo cruza montos en dólares.",
        },
        { status: 400 }
      );
    }

    const dates = drafts.map((movement) => movement.movementDate).sort();
    const from = addDays(dates[0], -MATCH_WINDOW_DAYS);
    const to = addDays(dates[dates.length - 1], MATCH_WINDOW_DAYS);

    const { data: receipts, error: receiptsError } = await ctx.supabase
      .from("collection_receipts")
      .select("id, debtor_id, amount, reference, paid_at, status")
      .eq("account_id", ctx.accountId)
      .in("status", ["pending", "approved"])
      .gte("paid_at", from)
      .lte("paid_at", to);

    if (receiptsError) {
      if (isMissingTable(receiptsError.code)) {
        return migrationPending();
      }
      throw new Error(receiptsError.message);
    }

    const candidates = (receipts ?? []) as BankReceiptCandidate[];

    const { data: statement, error: statementError } = await ctx.supabase
      .from("collection_bank_statements")
      .insert({
        account_id: ctx.accountId,
        bank,
        file_name: file.name.slice(0, 200),
        imported_by: ctx.userId,
        row_count: drafts.length,
      })
      .select("id")
      .single();

    if (statementError) {
      if (isMissingTable(statementError.code)) return migrationPending();
      throw new Error(statementError.message);
    }

    const statementId = statement.id as string;

    try {
      const payload = drafts.map((movement) => {
        const match = matchBankMovement(movement, candidates);
        return {
          account_id: ctx.accountId,
          statement_id: statementId,
          movement_date: movement.movementDate,
          reference: movement.reference,
          amount: movement.amount,
          currency: movement.currency,
          bank,
          description: movement.description,
          status: match.status,
          receipt_id: match.receiptId,
          matched_receipt_ids: match.matchedReceiptIds,
          note: match.note,
          fingerprint: fingerprint(movement, bank),
          raw: movement.raw,
        };
      });

      const inserted: { id: string; status: string }[] = [];
      for (let index = 0; index < payload.length; index += 500) {
        const { data, error } = await ctx.supabase
          .from("collection_bank_movements")
          .upsert(payload.slice(index, index + 500), {
            onConflict: "account_id,fingerprint",
            ignoreDuplicates: true,
          })
          .select("id, status");

        if (error) throw new Error(error.message);
        inserted.push(...((data ?? []) as { id: string; status: string }[]));
      }

      const matched = inserted.filter((row) => row.status === "matched").length;
      const skipped =
        parsed.skipped + skippedCurrency + (drafts.length - inserted.length);

      await ctx.supabase
        .from("collection_bank_statements")
        .update({
          row_count: drafts.length,
          matched_count: matched,
          skipped_count: skipped,
        })
        .eq("id", statementId)
        .eq("account_id", ctx.accountId);

      return NextResponse.json({
        statement_id: statementId,
        imported: inserted.length,
        matched,
        skipped,
        total_rows: parsed.movements.length + parsed.skipped,
      });
    } catch (err) {
      // Si falla la inserción de movimientos, no dejamos un estado de
      // cuenta vacío en el historial.
      await ctx.supabase
        .from("collection_bank_statements")
        .delete()
        .eq("id", statementId)
        .eq("account_id", ctx.accountId);
      throw err;
    }
  } catch (err) {
    return toErrorResponse(err);
  }
}

function fingerprint(
  movement: {
    movementDate: string;
    reference: string | null;
    amount: number;
    description: string | null;
  },
  bank: string
): string {
  const base = bankFingerprintBase({ ...movement, bank });
  return createHash("sha256").update(base).digest("hex");
}

function addDays(iso: string, days: number): string {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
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
