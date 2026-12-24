import { NextResponse } from "next/server";

import { createClient } from "@/lib/supabase/server";
import { isValidClientSessionId } from "@/lib/auth/session-server";

/**
 * POST /api/auth/sessions/heartbeat
 * Actualiza `last_seen_at` de la sesión actual y responde si sigue
 * activa. Si fue revocada (otro dispositivo inició sesión o un admin
 * la cerró), devuelve `{ active: false }`.
 */
export async function POST(request: Request) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await request.json().catch(() => null);
  const clientSessionId = body?.client_session_id;
  if (!isValidClientSessionId(clientSessionId)) {
    return NextResponse.json(
      { error: "client_session_id inválido." },
      { status: 400 },
    );
  }

  const { data: row, error } = await supabase
    .from("user_sessions")
    .select("id, revoked_at, revoked_reason")
    .eq("user_id", user.id)
    .eq("client_session_id", clientSessionId)
    .maybeSingle<{
      id: string;
      revoked_at: string | null;
      revoked_reason: string | null;
    }>();

  if (error) {
    console.error("[auth/sessions/heartbeat] lookup error:", error.message);
    return NextResponse.json(
      { error: "No se pudo consultar la sesión." },
      { status: 500 },
    );
  }

  if (!row) {
    return NextResponse.json(
      { active: false, reason: "not_registered" },
      { status: 404 },
    );
  }

  if (row.revoked_at) {
    return NextResponse.json({
      active: false,
      revoked_at: row.revoked_at,
      reason: row.revoked_reason ?? "session_revoked",
    });
  }

  const now = new Date().toISOString();
  const { error: touchError } = await supabase
    .from("user_sessions")
    .update({ last_seen_at: now })
    .eq("id", row.id)
    .eq("user_id", user.id);
  if (touchError) {
    console.error("[auth/sessions/heartbeat] touch error:", touchError.message);
    return NextResponse.json(
      { error: "No se pudo actualizar la sesión." },
      { status: 500 },
    );
  }

  return NextResponse.json({ active: true, last_seen_at: now });
}

/**
 * DELETE /api/auth/sessions/heartbeat
 * Marca como cerrada la sesión actual (logout normal o por inactividad).
 */
export async function DELETE(request: Request) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ ok: true });
  }

  const body = await request.json().catch(() => null);
  const clientSessionId = body?.client_session_id;
  const reason =
    body?.reason === "inactivity" ? "inactivity" : "sign_out";

  if (isValidClientSessionId(clientSessionId)) {
    await supabase
      .from("user_sessions")
      .update({
        revoked_at: new Date().toISOString(),
        revoked_reason: reason,
      })
      .eq("user_id", user.id)
      .eq("client_session_id", clientSessionId)
      .is("revoked_at", null);
  }

  return NextResponse.json({ ok: true });
}
