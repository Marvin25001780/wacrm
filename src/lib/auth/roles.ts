// ============================================================
// Account role helpers — pure, unit-testable, no I/O.
//
// Mirrors the `account_role_enum` Postgres type from migration
// 017_account_sharing.sql. The hierarchy is intentionally a flat
// ordinal (owner=4 … viewer=1) — it matches the same CASE
// expression the `is_account_member(account_id, min_role)` SQL
// helper uses, so server-side TypeScript guards and database-side
// RLS speak the same language.
//
// Predicates (`canManageMembers`, `canEditSettings`, …) are the
// single source of truth for "what can this role do?" — both
// API route guards and UI gates should call them rather than
// open-coding their own role checks. That keeps role-policy
// changes a one-file diff.
// ============================================================

export type AccountRole =
  | "seller"
  | "owner"
  | "admin"
  | "supervisor"
  | "agent"
  | "viewer";

/** Ordered list of every valid role, lowest privilege first. */
export const ACCOUNT_ROLES: readonly AccountRole[] = [
  "seller",
  "viewer",
  "agent",
  "supervisor",
  "admin",
  "owner",
] as const;

/**
 * Numeric rank of a role. Higher = more privileged. Mirrors the
 * CASE expression in `is_account_member` so JS/SQL stay aligned.
 *
 * `supervisor` sits between agent and admin: it inherits operational
 * capabilities (rank >= agent) but none of the administrative ones
 * (rank >= admin).
 *
 * `seller` (Drostig, migración 170) is intentionally rank 0, below
 * `viewer`: it is a POS/marketplace-only role and must NOT satisfy any
 * CRM capability or `hasMinRole(role, "viewer")`. The SQL helper
 * `is_account_member` (160) still has no CASE branch for `seller` (it
 * resolves to NULL → not a member), which is exactly what keeps a
 * seller out of every CRM table guarded by that helper. POS access is
 * resolved separately by `pos_is_member`/`pos_can_for` (migration 171).
 * Keep this divergence intentional if either side changes.
 */
export function roleRank(role: AccountRole): number {
  switch (role) {
    case "owner":
      return 5;
    case "admin":
      return 4;
    case "supervisor":
      return 3;
    case "agent":
      return 2;
    case "viewer":
      return 1;
    case "seller":
      return 0;
  }
}

/**
 * True iff `role` is at least as privileged as `min`. Use this
 * for any "user has at least admin" / "at least agent" checks.
 */
export function hasMinRole(role: AccountRole, min: AccountRole): boolean {
  return roleRank(role) >= roleRank(min);
}

/** Type-narrow an unknown string into a valid `AccountRole`. */
export function isAccountRole(value: unknown): value is AccountRole {
  return (
    typeof value === "string" &&
    (ACCOUNT_ROLES as readonly string[]).includes(value)
  );
}

// ============================================================
// Capability predicates
//
// Every UI gate and API route guard should call one of these
// instead of comparing role strings inline. Adding a capability
// = one new predicate here + one call site change per consumer.
// ============================================================

/** Owner / admin: invite, remove, change roles. */
export function canManageMembers(role: AccountRole): boolean {
  return hasMinRole(role, "admin");
}

/**
 * Owner / admin / self: edit the name a person shows in THIS
 * workspace (`account_members.display_name`, migration 110).
 *
 * Mirrors the rule in the `set_member_display_name` RPC:
 *   - everyone can rename themselves;
 *   - the owner can rename anyone in the workspace;
 *   - an admin can only rename agents/viewers (never the owner or
 *     another admin — same asymmetry as the POS permission rules).
 */
export function canRenameWorkspaceMember(args: {
  actorRole: AccountRole | null;
  targetRole: AccountRole;
  isSelf: boolean;
}): boolean {
  const { actorRole, targetRole, isSelf } = args;
  if (isSelf) return true;
  if (!actorRole || !canManageMembers(actorRole)) return false;
  if (actorRole === "owner") return true;
  return (
    targetRole === "agent" ||
    targetRole === "supervisor" ||
    targetRole === "viewer" ||
    targetRole === "seller"
  );
}

/**
 * Owner / admin: edit account-wide settings (WhatsApp config,
 * message templates, pipelines, tags, custom fields, account
 * name). Excludes per-user settings like avatar or own password.
 */
export function canEditSettings(role: AccountRole): boolean {
  return hasMinRole(role, "admin");
}

/**
 * Supervisor / admin / owner: supervisar la operación y configurar lo
 * operativo (colas ATC, reglas de asignación, motivos de cierre,
 * umbrales de supervisión, métricas y adherencia). No administra
 * miembros, canales, IA, correo, claves API ni facturación.
 */
export function canSupervise(role: AccountRole): boolean {
  return hasMinRole(role, "supervisor");
}

/**
 * Owner / admin / agent: write operational data — send messages,
 * reply to conversations, move deals, close/assign conversations.
 * Viewers are read-only.
 */
export function canSendMessages(role: AccountRole): boolean {
  return hasMinRole(role, "agent");
}

/**
 * Viewer: read-only across everything. Provided as a positive
 * predicate so UI gates read naturally (`if (canViewOnly(role))`
 * shows the "Read-only" tooltip without inverting `canSendMessages`).
 */
export function canViewOnly(role: AccountRole): boolean {
  return role === "viewer";
}

// ============================================================
// Record-level CRUD predicates
//
// The CRM distinguishes between *operational* state changes
// (sending a message, moving a deal, closing a conversation) and
// *structural* record edits (changing a contact's email, deleting
// a lead). Agents are allowed to create records and perform
// operational actions, but they cannot edit or delete existing
// records. Admins and owners retain full CRUD.
// ============================================================

/** Agent+ can create new contacts, leads, deals, notes, etc. */
export function canCreateRecord(role: AccountRole): boolean {
  return hasMinRole(role, "agent");
}

/** Only admin/owner can edit existing records. */
export function canUpdateRecord(role: AccountRole): boolean {
  return hasMinRole(role, "admin");
}

/** Only admin/owner can delete existing records. */
export function canDeleteRecord(role: AccountRole): boolean {
  return hasMinRole(role, "admin");
}

/** Owner only: irreversible destructive operations. */
export function canDeleteAccount(role: AccountRole): boolean {
  return role === "owner";
}

/** Owner only: hand the account to another member. */
export function canTransferOwnership(role: AccountRole): boolean {
  return role === "owner";
}
