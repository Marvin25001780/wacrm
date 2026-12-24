import { NextResponse } from "next/server";

import { createClient } from "@/lib/supabase/server";
import {
  collectSessionMeta,
  isValidClientSessionId,
} from "@/lib/auth/session-server";

interface SessionListRow {
  id: string;
  client_session_id: string;
  device_label: string;
  browser: string | null;
  os: string | null;
  device_type: string | null;
  ip: string | null;
  city: string | null;
  region: string | null;
  country: string | null;
  created_at: string;
  last_seen_at: string;
  revoked_at: string | null;
  revoked_reason: string | null;
}

async function currentUser() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return { supabase, user };
}

/**
 * GET /api/auth/sessions?current=<client_session_id>
 * Lista las sesiones del usuario autenticado (activas e historial).
 */
export async function GET(request: Request) {
  const { supabase, user } = await currentUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const current = new URL(request.url).searchParams.get("current");
  const { data, error } = await supabase
    .from("user_sessions")
    .select(
      "id, client_session_id, device_label, browser, os, device_type, ip, city, region, country, created_at, last_seen_at, revoked_at, revoked_reason",
    )
    .eq("user_id", user.id)
    .order("last_seen_at", { ascending: false })
    .limit(40)
    .returns<SessionListRow[]>();

  if (error) {
    console.error("[auth/sessions GET] error:", error.message);
    return NextResponse.json(
      { error: "No se pudieron cargar las sesiones." },
      { status: 500 },
    );
  }

  return NextResponse.json({
    sessions: (data ?? []).map((row) => ({
      id: row.id,
      device_label: row.device_label,
      browser: row.browser,
      os: row.os,
      device_type: row.device_type,
      ip: row.ip,
      city: row.city,
      region: row.region,
      country: row.country,
      created_at: row.created_at,
      last_seen_at: row.last_seen_at,
      revoked_at: row.revoked_at,
      revoked_reason: row.revoked_reason,
      is_current: Boolean(current && row.client_session_id === current),
      active: row.revoked_at === null,
    })),
  });
}

/**
 * POST /api/auth/sessions
 * Registra la sesión actual. Si es un dispositivo nuevo, revoca las
 * demás sesiones activas del usuario (sesión única).
 */
export async function POST(request: Request) {
  const { supabase, user } = await currentUser();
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

  const meta = collectSessionMeta(request);
  const now = new Date().toISOString();

  const { data: profileRow } = await supabase
    .from("profiles")
    .select("account_id")
    .eq("user_id", user.id)
    .maybeSingle<{ account_id: string | null }>();
  const accountId = profileRow?.account_id ?? null;

  const { data: existing, error: lookupError } = await supabase
    .from("user_sessions")
    .select("id, revoked_at, revoked_reason")
    .eq("user_id", user.id)
    .eq("client_session_id", clientSessionId)
    .maybeSingle<{
      id: string;
      revoked_at: string | null;
      revoked_reason: string | null;
    }>();

  if (lookupError) {
    console.error("[auth/sessions POST] lookup error:", lookupError.message);
    return NextResponse.json(
      { error: "No se pudo registrar la sesión." },
      { status: 500 },
    );
  }

  if (existing) {
    if (existing.revoked_at) {
      return NextResponse.json(
        {
          active: false,
          reason: existing.revoked_reason ?? "session_revoked",
        },
        { status: 409 },
      );
    }

    const { error: updateError } = await supabase
      .from("user_sessions")
      .update({ ...meta, account_id: accountId, last_seen_at: now })
      .eq("id", existing.id)
      .eq("user_id", user.id);
    if (updateError) {
      console.error("[auth/sessions POST] touch error:", updateError.message);
      return NextResponse.json(
        { error: "No se pudo actualizar la sesión." },
        { status: 500 },
      );
    }
    return NextResponse.json({
      active: true,
      session_id: existing.id,
      registered: false,
    });
  }

  // Dispositivo/sesión nueva: revocar las demás sesiones activas.
  const { error: revokeError } = await supabase
    .from("user_sessions")
    .update({ revoked_at: now, revoked_reason: "new_login" })
    .eq("user_id", user.id)
    .is("revoked_at", null)
    .neq("client_session_id", clientSessionId);
  if (revokeError) {
    console.error("[auth/sessions POST] revoke error:", revokeError.message);
    return NextResponse.json(
      { error: "No se pudo cerrar las sesiones anteriores." },
      { status: 500 },
    );
  }

  const { data: inserted, error: insertError } = await supabase
    .from("user_sessions")
    .insert({
      user_id: user.id,
      account_id: accountId,
      client_session_id: clientSessionId,
      ...meta,
      last_seen_at: now,
    })
    .select("id")
    .single<{ id: string }>();

  if (insertError) {
    // Carrera con otra pestaña que registró el mismo id: se trata como
    // sesión ya existente si la fila quedó activa.
    if (insertError.code === "23505") {
      const { data: raced } = await supabase
        .from("user_sessions")
        .select("id, revoked_at, revoked_reason")
        .eq("user_id", user.id)
        .eq("client_session_id", clientSessionId)
        .maybeSingle<{
          id: string;
          revoked_at: string | null;
          revoked_reason: string | null;
        }>();
      if (raced && !raced.revoked_at) {
        return NextResponse.json({
          active: true,
          session_id: raced.id,
          registered: false,
        });
      }
      return NextResponse.json(
        { active: false, reason: raced?.revoked_reason ?? "session_revoked" },
        { status: 409 },
      );
    }
    console.error("[auth/sessions POST] insert error:", insertError.message);
    return NextResponse.json(
      { error: "No se pudo registrar la sesión." },
      { status: 500 },
    );
  }

  return NextResponse.json({
    active: true,
    session_id: inserted.id,
    registered: true,
  });
}
