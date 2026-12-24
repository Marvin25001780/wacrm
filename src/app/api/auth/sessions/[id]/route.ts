import { NextResponse } from "next/server";

import { createClient } from "@/lib/supabase/server";

/**
 * DELETE /api/auth/sessions/[id]
 * Revoca una sesión propia (cerrar sesión en otro dispositivo).
 */
export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const uuidRe =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!uuidRe.test(id)) {
    return NextResponse.json({ error: "Sesión inválida." }, { status: 400 });
  }

  const { data, error } = await supabase
    .from("user_sessions")
    .update({
      revoked_at: new Date().toISOString(),
      revoked_reason: "revoked_by_user",
    })
    .eq("id", id)
    .eq("user_id", user.id)
    .is("revoked_at", null)
    .select("id")
    .maybeSingle<{ id: string }>();

  if (error) {
    console.error("[auth/sessions DELETE] error:", error.message);
    return NextResponse.json(
      { error: "No se pudo cerrar la sesión." },
      { status: 500 },
    );
  }
  if (!data) {
    return NextResponse.json(
      { error: "Sesión no encontrada o ya cerrada." },
      { status: 404 },
    );
  }

  return NextResponse.json({ ok: true });
}
