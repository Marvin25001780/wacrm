import { NextResponse } from "next/server";

import { requireRole, toErrorResponse } from "@/lib/auth/account";

/**
 * POST /api/cobranza/promises/[id]/renegotiate
 *
 * Crea un acuerdo nuevo enlazado al anterior y cierra el anterior
 * (migración 148). La RPC valida negocio, deudor, crédito, estado y
 * que el acuerdo no haya sido reemplazado ya. Aquí solo se normaliza
 * la entrada y se traducen los errores de Postgres a HTTP.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const ctx = await requireRole("agent");
    const { id } = await params;
    const body = (await request.json().catch(() => ({}))) as {
      amount?: unknown;
      dueDate?: unknown;
      notes?: unknown;
    };

    const amount =
      typeof body.amount === "number" ? body.amount : Number(body.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      return NextResponse.json(
        { error: "El monto del nuevo acuerdo debe ser mayor que cero." },
        { status: 400 },
      );
    }

    const dueDate =
      typeof body.dueDate === "string" ? body.dueDate.trim().slice(0, 10) : "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
      return NextResponse.json(
        { error: "La fecha del nuevo acuerdo es obligatoria." },
        { status: 400 },
      );
    }

    const notes =
      typeof body.notes === "string" ? body.notes.trim().slice(0, 2000) : null;

    const { data, error } = await ctx.supabase.rpc(
      "collection_renegotiate_promise",
      {
        p_promise_id: id,
        p_amount: Math.round(amount * 100) / 100,
        p_due_date: dueDate,
        p_notes: notes || null,
      },
    );

    if (error) {
      if (isMissingFunction(error)) {
        return NextResponse.json(
          {
            error:
              "Falta aplicar la migración 148_collection_promise_renegotiation.sql para renegociar acuerdos.",
            migration: "148",
          },
          { status: 409 },
        );
      }
      return NextResponse.json(
        { error: error.message },
        { status: statusForError(error.code) },
      );
    }

    return NextResponse.json({ promise: data });
  } catch (error) {
    return toErrorResponse(error);
  }
}

function isMissingFunction(error: { code?: string } | null): boolean {
  return (
    error?.code === "42883" ||
    error?.code === "PGRST202" ||
    error?.code === "PGRST205"
  );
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
