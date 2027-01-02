// ============================================================
// GET /api/account/members
//
// Lists every member of the caller's ACTIVE account.
//
// Source of truth
//   `account_members` (066), not `profiles`. In the multi-workspace
//   model `profiles` holds one row per person and only stores the
//   account they have active right now; a teammate whose active
//   account is another workspace would vanish from this roster.
//   `account_member_roster()` (109) resolves the roster server-side
//   with SECURITY DEFINER, so profiles RLS does not hide those rows.
//
// Field visibility
//   The RPC nulls `email` for agents/viewers; the route applies the
//   same rule again so the legacy fallback (before 109 is applied)
//   behaves identically. Sensitive fields are returned only to
//   admin+.
//
// Nombres por negocio (110)
//   `full_name` llega ya resuelto por el RPC (display_name del negocio
//   -> profiles.full_name -> correo). `display_name` es el alias
//   propio de ESTE negocio y se devuelve aparte para que Usuarios
//   pueda prellenar el campo sin confundirlo con el nombre global.
// ============================================================

import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

import { getCurrentAccount, toErrorResponse } from "@/lib/auth/account";
import { canManageMembers, isAccountRole } from "@/lib/auth/roles";
import type { AccountMember } from "@/types";

interface RosterRow {
  user_id: string;
  full_name: string | null;
  display_name?: string | null;
  email: string | null;
  avatar_url: string | null;
  role: string;
  joined_at: string;
  agent_skills?: unknown;
}

export async function GET() {
  try {
    const ctx = await getCurrentAccount();

    const { data, error } = await ctx.supabase.rpc("account_member_roster");

    // Before 109 is applied the RPC does not exist (PGRST202 from
    // PostgREST, 42883 from Postgres). Fall back to the old
    // profiles-based query so the tab keeps working; it is only
    // accurate while every member's active account is this one.
    const rpcMissing =
      error?.code === "PGRST202" || error?.code === "42883";

    let rows: RosterRow[];

    if (error && !rpcMissing) {
      console.error("[GET /api/account/members] roster error:", error);
      return NextResponse.json(
        { error: "Failed to load members" },
        { status: 500 },
      );
    }

    if (error) {
      console.warn(
        "[GET /api/account/members] account_member_roster() missing; apply migration 109",
      );
      const { data: legacy, error: legacyError } = await ctx.supabase
        .from("profiles")
        .select(
          "user_id, full_name, email, avatar_url, account_role, created_at",
        )
        .eq("account_id", ctx.accountId)
        .order("created_at", { ascending: true });

      if (legacyError) {
        console.error(
          "[GET /api/account/members] legacy fetch error:",
          legacyError,
        );
        return NextResponse.json(
          { error: "Failed to load members" },
          { status: 500 },
        );
      }

      rows = (legacy ?? []).map((row) => ({
        user_id: row.user_id,
        full_name: row.full_name,
        display_name: null,
        email: row.email,
        avatar_url: row.avatar_url,
        role: row.account_role,
        joined_at: row.created_at,
        agent_skills: [],
      }));
    } else {
      rows = (data ?? []) as RosterRow[];
    }

    const canSeeEmails = canManageMembers(ctx.role);

    // Resolve `profiles.id` for every roster user. The profiles RLS
    // policy only exposes rows whose ACTIVE account is the caller's,
    // so a teammate active in another workspace is invisible to a
    // plain client query; the service-role lookup is limited to the
    // user ids already returned for the caller's active account.
    const userIds = Array.from(new Set(rows.map((row) => row.user_id)));
    const profileIds = new Map<string, string>();
    if (
      userIds.length > 0 &&
      process.env.NEXT_PUBLIC_SUPABASE_URL &&
      process.env.SUPABASE_SERVICE_ROLE_KEY
    ) {
      try {
        const admin = createClient(
          process.env.NEXT_PUBLIC_SUPABASE_URL,
          process.env.SUPABASE_SERVICE_ROLE_KEY,
          { auth: { persistSession: false, autoRefreshToken: false } },
        );
        const { data: profileRows, error: profileError } = await admin
          .from("profiles")
          .select("id, user_id")
          .in("user_id", userIds);
        if (profileError) {
          console.error(
            "[GET /api/account/members] profile id lookup error:",
            profileError,
          );
        } else {
          for (const profileRow of profileRows ?? []) {
            if (profileRow.user_id && profileRow.id) {
              profileIds.set(profileRow.user_id, profileRow.id);
            }
          }
        }
      } catch (lookupError) {
        console.error(
          "[GET /api/account/members] profile id lookup failed:",
          lookupError,
        );
      }
    }

    const members: AccountMember[] = rows.flatMap((row) => {
      // Defensive: the DB enum should never let an unknown role
      // through, but if a migration ever broadens the enum without
      // updating TS, skip the row rather than crash the page.
      if (!isAccountRole(row.role)) return [];
      return [
        {
          user_id: row.user_id,
          profile_id: profileIds.get(row.user_id) ?? null,
          full_name: row.full_name ?? "",
          display_name: row.display_name ?? null,
          email: canSeeEmails ? row.email : null,
          avatar_url: row.avatar_url,
          role: row.role,
          joined_at: row.joined_at,
          agent_skills: Array.isArray(row.agent_skills)
            ? row.agent_skills.filter(
                (skill): skill is string => typeof skill === "string",
              )
            : [],
        },
      ];
    });

    return NextResponse.json({ members });
  } catch (err) {
    return toErrorResponse(err);
  }
}
