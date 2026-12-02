import { createHash, randomBytes } from "node:crypto";
import { NextResponse } from "next/server";

import { requireRole, toErrorResponse } from "@/lib/auth/account";
import { getSiteBaseUrl } from "@/lib/collections/payment-links";
import {
  MAX_ACTIVE_PORTAL_LINKS,
  PORTAL_LINK_DAYS,
  buildPortalUrl,
  portalLinkState,
  type PortalTokenSummary,
} from "@/lib/collections/portal";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * GET /api/cobranza/portal/link?debtor_id=...
 *
 * Enlaces del deudor para la ficha del agente. Nunca devuelve el
 * token en claro: la base solo guarda el hash. Sirve para ver cuál
 * está vigente, cuándo se usó y revocarlo.
 */
export async function GET(request: Request) {
  try {
    const ctx = await requireRole("agent");
    const debtorId = new URL(request.url).searchParams.get("debtor_id")?.trim();

    if (!debtorId || !UUID_RE.test(debtorId)) {
      return NextResponse.json(
        { error: "Indica un deudor válido." },
        { status: 400 }
      );
    }

    const { data, error } = await ctx.supabase
      .from("collection_portal_tokens")
      .select("id, created_at, expires_at, revoked_at, last_used_at, use_count")
      .eq("account_id", ctx.accountId)
      .eq("debtor_id", debtorId)
      .order("created_at", { ascending: false })
      .limit(10);

    if (error) {
      if (isMissingTable(error.code)) return migrationPending();
      throw new Error(error.message);
    }

    const tokens = ((data ?? []) as PortalTokenSummary[]).map((token) => ({
      ...token,
      state: portalLinkState(token),
    }));

    return NextResponse.json({ tokens });
  } catch (err) {
    return toErrorResponse(err);
  }
}

/**
 * POST /api/cobranza/portal/link
 *
 * Genera un enlace nuevo para el deudor. El token (32 bytes) se crea
 * aquí y solo se muestra una vez; la base guarda su SHA-256. Si el
 * deudor ya tiene MAX_ACTIVE_PORTAL_LINKS vigentes, se revoca el más
 * antiguo para no acumular enlaces eternos.
 *
 * Body: { debtor_id: string }
 */
export async function POST(request: Request) {
  try {
    const ctx = await requireRole("agent");
    const body = (await request.json().catch(() => null)) as
      | { debtor_id?: unknown }
      | null;
    const debtorId =
      typeof body?.debtor_id === "string" ? body.debtor_id.trim() : "";

    if (!UUID_RE.test(debtorId)) {
      return NextResponse.json(
        { error: "Indica un deudor válido." },
        { status: 400 }
      );
    }

    const { data: debtor, error: debtorError } = await ctx.supabase
      .from("collection_debtors")
      .select("id, name")
      .eq("id", debtorId)
      .eq("account_id", ctx.accountId)
      .maybeSingle();

    if (debtorError) {
      if (isMissingTable(debtorError.code)) return migrationPending();
      throw new Error(debtorError.message);
    }
    if (!debtor) {
      return NextResponse.json(
        { error: "Ese deudor no pertenece a esta cuenta." },
        { status: 404 }
      );
    }

    const now = new Date();
    const { data: active, error: activeError } = await ctx.supabase
      .from("collection_portal_tokens")
      .select("id, expires_at, revoked_at")
      .eq("account_id", ctx.accountId)
      .eq("debtor_id", debtorId)
      .is("revoked_at", null)
      .gt("expires_at", now.toISOString())
      .order("created_at", { ascending: true });

    if (activeError) {
      if (isMissingTable(activeError.code)) return migrationPending();
      throw new Error(activeError.message);
    }

    const extra = (active ?? []).length - (MAX_ACTIVE_PORTAL_LINKS - 1);
    if (extra > 0) {
      const toRevoke = (active ?? []).slice(0, extra).map((row) => row.id as string);
      const { error: revokeError } = await ctx.supabase
        .from("collection_portal_tokens")
        .update({ revoked_at: now.toISOString() })
        .eq("account_id", ctx.accountId)
        .in("id", toRevoke);

      if (revokeError) throw new Error(revokeError.message);
    }

    const token = randomBytes(32).toString("base64url");
    const expiresAt = new Date(
      now.getTime() + PORTAL_LINK_DAYS * 86_400_000
    ).toISOString();

    const { data: created, error: insertError } = await ctx.supabase
      .from("collection_portal_tokens")
      .insert({
        account_id: ctx.accountId,
        debtor_id: debtorId,
        token_hash: hashToken(token),
        expires_at: expiresAt,
        created_by: ctx.userId,
      })
      .select("id")
      .single();

    if (insertError) {
      if (isMissingTable(insertError.code)) return migrationPending();
      throw new Error(insertError.message);
    }

    const base = getSiteBaseUrl(request);
    if (!base) {
      return NextResponse.json(
        { error: "No se pudo determinar la URL del sitio para el enlace." },
        { status: 500 }
      );
    }

    return NextResponse.json({
      token_id: created.id,
      url: buildPortalUrl(base, token),
      expires_at: expiresAt,
      debtor_name: debtor.name ?? null,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

/**
 * DELETE /api/cobranza/portal/link?token_id=...
 *
 * Revoca un enlace. El deudor que lo tenga abierto deja de ver datos
 * en la siguiente carga.
 */
export async function DELETE(request: Request) {
  try {
    const ctx = await requireRole("agent");
    const tokenId = new URL(request.url).searchParams.get("token_id")?.trim();

    if (!tokenId || !UUID_RE.test(tokenId)) {
      return NextResponse.json(
        { error: "Indica un enlace válido." },
        { status: 400 }
      );
    }

    const { data, error } = await ctx.supabase
      .from("collection_portal_tokens")
      .update({ revoked_at: new Date().toISOString() })
      .eq("id", tokenId)
      .eq("account_id", ctx.accountId)
      .is("revoked_at", null)
      .select("id")
      .maybeSingle();

    if (error) {
      if (isMissingTable(error.code)) return migrationPending();
      throw new Error(error.message);
    }
    if (!data) {
      return NextResponse.json(
        { error: "El enlace no existe o ya estaba revocado." },
        { status: 404 }
      );
    }

    return NextResponse.json({ revoked: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}

function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

function migrationPending() {
  return NextResponse.json(
    {
      error:
        "Falta aplicar la migración 140_collection_client_portal.sql para usar el portal del cliente.",
      migration: "140",
    },
    { status: 409 }
  );
}

function isMissingTable(code?: string): boolean {
  return code === "42P01" || code === "PGRST205";
}
