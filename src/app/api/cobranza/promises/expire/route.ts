import { NextResponse } from "next/server";

import { requireRole, toErrorResponse } from "@/lib/auth/account";
import { checkCronAuth } from "@/lib/cron-auth";
import { supabaseAdmin } from "@/lib/flows/admin-client";

/**
 * POST /api/cobranza/promises/expire
 *
 * Marca rotas las PTP vencidas con pago incompleto, con la fecha local
 * del negocio (migración 131). Sustituye al cron manual de la 076, que
 * comparaba contra UTC. Es idempotente: correrlo dos veces no cambia
 * nada la segunda vez.
 */
export async function POST() {
  try {
    const ctx = await requireRole("supervisor");

    const { data, error } = await ctx.supabase.rpc("collection_expire_promises", {
      p_account_id: ctx.accountId,
    });

    if (error) {
      if (
        ["42883", "42P01", "42703", "PGRST202", "PGRST205"].includes(
          error.code ?? "",
        )
      ) {
        return NextResponse.json(
          {
            error:
              "Falta aplicar la migración 131_collection_promise_lifecycle.sql para cerrar PTP vencidas.",
            migration: "131",
          },
          { status: 409 },
        );
      }
      return NextResponse.json(
        { error: error.message },
        { status: error.code === "42501" ? 403 : 400 },
      );
    }

    const result = (Array.isArray(data) ? data[0] : data) as
      | { closed?: number; today?: string; timezone?: string }
      | null;

    return NextResponse.json({
      closed: Number(result?.closed) || 0,
      today: result?.today ?? null,
      timezone: result?.timezone ?? null,
    });
  } catch (error) {
    return toErrorResponse(error);
  }
}

/**
 * GET /api/cobranza/promises/expire
 *
 * Variante para cron (cada 5 minutos): recorre todos los negocios y
 * cierra las PTP vencidas con la fecha local de cada uno. Requiere
 * `x-cron-secret` o `Authorization: Bearer <AUTOMATION_CRON_SECRET>`.
 */
export async function GET(request: Request) {
  const denied = checkCronAuth(request);
  if (denied) return denied;

  const db = supabaseAdmin();
  const { data: accounts, error } = await db
    .from("accounts")
    .select("id")
    .order("created_at", { ascending: true })
    .limit(500);

  if (error) {
    console.error("[promises/expire cron] accounts:", error.message);
    return NextResponse.json(
      { error: "No se pudieron cargar los negocios." },
      { status: 500 },
    );
  }

  const results: Array<{
    account_id: string;
    status: "ok" | "error";
    closed?: number;
    today?: string | null;
    timezone?: string | null;
    error?: string;
  }> = [];

  for (const account of (accounts ?? []) as { id: string }[]) {
    const { data, error: rpcError } = await db.rpc(
      "collection_expire_promises",
      { p_account_id: account.id },
    );
    if (rpcError) {
      const missing = ["42883", "42P01", "42703", "PGRST202", "PGRST205"].includes(
        rpcError.code ?? "",
      );
      console.error(
        "[promises/expire cron]",
        account.id,
        rpcError.message,
      );
      results.push({
        account_id: account.id,
        status: "error",
        error: missing
          ? "Falta aplicar la migración 131_collection_promise_lifecycle.sql."
          : rpcError.message,
      });
      continue;
    }
    const result = (Array.isArray(data) ? data[0] : data) as
      | { closed?: number; today?: string; timezone?: string }
      | null;
    results.push({
      account_id: account.id,
      status: "ok",
      closed: Number(result?.closed) || 0,
      today: result?.today ?? null,
      timezone: result?.timezone ?? null,
    });
  }

  return NextResponse.json({
    ok: results.every((result) => result.status !== "error"),
    ran_at: new Date().toISOString(),
    accounts: results,
  });
}
