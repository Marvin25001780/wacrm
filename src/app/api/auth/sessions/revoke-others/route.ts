import { NextResponse } from "next/server";

import { createClient } from "@/lib/supabase/server";
import { isValidClientSessionId } from "@/lib/auth/session-server";

/**
 * POST /api/auth/sessions/revoke-others
 * Revoca todas las sesiones activas del usuario menos la actual.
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
  const currentId = body?.current_client_session_id;
  if (!isValidClientSessionId(currentId)) {
    return NextResponse.json(
      { error: "current_client_session_id inválido." },
      { status: 400 },
    );
  }

  const { error } = await supabase
    .from("user_sessions")
    .update({
      revoked_at: new Date().toISOString(),
      revoked_reason: "revoked_by_user",
    })
    .eq("user_id", user.id)
    .is("revoked_at", null)
    .neq("client_session_id", currentId);

  if (error) {
    console.error("[auth/sessions/revoke-others] error:", error.message);
    return NextResponse.json(
      { error: "No se pudieron cerrar las otras sesiones." },
      { status: 500 },
    );
  }

  return NextResponse.json({ ok: true });
}
