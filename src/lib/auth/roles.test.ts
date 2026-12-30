import { describe, expect, it } from "vitest";
import {
  ACCOUNT_ROLES,
  type AccountRole,
  canDeleteAccount,
  canEditSettings,
  canManageMembers,
  canRenameWorkspaceMember,
  canSendMessages,
  canSupervise,
  canTransferOwnership,
  canViewOnly,
  hasMinRole,
  isAccountRole,
  roleRank,
} from "./roles";

describe("roleRank", () => {
  it("orders owner > admin > supervisor > agent > viewer > seller", () => {
    expect(roleRank("owner")).toBeGreaterThan(roleRank("admin"));
    expect(roleRank("admin")).toBeGreaterThan(roleRank("supervisor"));
    expect(roleRank("supervisor")).toBeGreaterThan(roleRank("agent"));
    expect(roleRank("agent")).toBeGreaterThan(roleRank("viewer"));
    expect(roleRank("viewer")).toBeGreaterThan(roleRank("seller"));
  });

  it("matches the SQL helper's numeric mapping", () => {
    // Keep these in lockstep with `is_account_member`'s CASE expression
    // in supabase/migrations/160_supervisor_permissions.sql — any change
    // here means the SQL helper needs the same change.
    expect(roleRank("owner")).toBe(5);
    expect(roleRank("admin")).toBe(4);
    expect(roleRank("supervisor")).toBe(3);
    expect(roleRank("agent")).toBe(2);
    expect(roleRank("viewer")).toBe(1);
    // `seller` is deliberately absent from the SQL CASE (NULL → not a
    // CRM member). Rank 0 keeps every CRM predicate false in TS too.
    expect(roleRank("seller")).toBe(0);
  });
});

describe("hasMinRole", () => {
  it("returns true when role meets the threshold", () => {
    expect(hasMinRole("owner", "viewer")).toBe(true);
    expect(hasMinRole("admin", "agent")).toBe(true);
    expect(hasMinRole("agent", "agent")).toBe(true);
  });

  it("returns false when role is below the threshold", () => {
    expect(hasMinRole("viewer", "agent")).toBe(false);
    expect(hasMinRole("agent", "admin")).toBe(false);
    expect(hasMinRole("admin", "owner")).toBe(false);
  });

  // The full matrix — useful as a regression net if anyone reshuffles
  // the rank table.
  it.each<[AccountRole, AccountRole, boolean]>([
    ["owner", "owner", true],
    ["owner", "admin", true],
    ["owner", "supervisor", true],
    ["owner", "agent", true],
    ["owner", "viewer", true],
    ["admin", "owner", false],
    ["admin", "admin", true],
    ["admin", "supervisor", true],
    ["admin", "agent", true],
    ["admin", "viewer", true],
    ["supervisor", "owner", false],
    ["supervisor", "admin", false],
    ["supervisor", "supervisor", true],
    ["supervisor", "agent", true],
    ["supervisor", "viewer", true],
    ["agent", "owner", false],
    ["agent", "admin", false],
    ["agent", "supervisor", false],
    ["agent", "agent", true],
    ["agent", "viewer", true],
    ["viewer", "owner", false],
    ["viewer", "admin", false],
    ["viewer", "supervisor", false],
    ["viewer", "agent", false],
    ["viewer", "viewer", true],
    ["seller", "owner", false],
    ["seller", "admin", false],
    ["seller", "supervisor", false],
    ["seller", "agent", false],
    ["seller", "viewer", false],
    ["seller", "seller", true],
  ])("%s vs min %s → %s", (role, min, expected) => {
    expect(hasMinRole(role, min)).toBe(expected);
  });
});

describe("isAccountRole", () => {
  it("accepts every value in ACCOUNT_ROLES", () => {
    for (const role of ACCOUNT_ROLES) {
      expect(isAccountRole(role)).toBe(true);
    }
  });

  it("rejects garbage / case mismatch / non-strings", () => {
    expect(isAccountRole("Owner")).toBe(false);
    expect(isAccountRole("")).toBe(false);
    expect(isAccountRole(null)).toBe(false);
    expect(isAccountRole(undefined)).toBe(false);
    expect(isAccountRole(123)).toBe(false);
    expect(isAccountRole("superuser")).toBe(false);
  });
});

describe("capability predicates", () => {
  it("canManageMembers: admin+ only", () => {
    expect(canManageMembers("owner")).toBe(true);
    expect(canManageMembers("admin")).toBe(true);
    expect(canManageMembers("supervisor")).toBe(false);
    expect(canManageMembers("agent")).toBe(false);
    expect(canManageMembers("viewer")).toBe(false);
  });

  it("canSupervise: supervisor+ only", () => {
    expect(canSupervise("owner")).toBe(true);
    expect(canSupervise("admin")).toBe(true);
    expect(canSupervise("supervisor")).toBe(true);
    expect(canSupervise("agent")).toBe(false);
    expect(canSupervise("viewer")).toBe(false);
  });

  it("canEditSettings: admin+ only", () => {
    expect(canEditSettings("owner")).toBe(true);
    expect(canEditSettings("admin")).toBe(true);
    expect(canEditSettings("supervisor")).toBe(false);
    expect(canEditSettings("agent")).toBe(false);
    expect(canEditSettings("viewer")).toBe(false);
  });

  it("canRenameWorkspaceMember: self always, owner anyone, admin only agents/viewers", () => {
    // Cada quien puede editar su propio nombre sin importar su rol.
    for (const actorRole of ACCOUNT_ROLES) {
      expect(
        canRenameWorkspaceMember({
          actorRole,
          targetRole: actorRole,
          isSelf: true,
        }),
      ).toBe(true);
    }

    // El dueño renombra a cualquiera de su negocio.
    for (const targetRole of ACCOUNT_ROLES) {
      expect(
        canRenameWorkspaceMember({
          actorRole: "owner",
          targetRole,
          isSelf: false,
        }),
      ).toBe(true);
    }

    // Un admin también puede renombrar vendedores (seller) de Drostig.
    expect(
      canRenameWorkspaceMember({
        actorRole: "admin",
        targetRole: "seller",
        isSelf: false,
      }),
    ).toBe(true);

    // Un admin solo toca agentes, supervisores, vendedores y espectadores.
    expect(
      canRenameWorkspaceMember({
        actorRole: "admin",
        targetRole: "agent",
        isSelf: false,
      }),
    ).toBe(true);
    expect(
      canRenameWorkspaceMember({
        actorRole: "admin",
        targetRole: "supervisor",
        isSelf: false,
      }),
    ).toBe(true);
    expect(
      canRenameWorkspaceMember({
        actorRole: "admin",
        targetRole: "viewer",
        isSelf: false,
      }),
    ).toBe(true);
    expect(
      canRenameWorkspaceMember({
        actorRole: "admin",
        targetRole: "admin",
        isSelf: false,
      }),
    ).toBe(false);
    expect(
      canRenameWorkspaceMember({
        actorRole: "admin",
        targetRole: "owner",
        isSelf: false,
      }),
    ).toBe(false);

    // Agentes, espectadores y vendedores no renombran a nadie más.
    for (const actorRole of ["agent", "viewer", "seller"] as AccountRole[]) {
      expect(
        canRenameWorkspaceMember({
          actorRole,
          targetRole: "agent",
          isSelf: false,
        }),
      ).toBe(false);
    }
  });

  it("canSendMessages: agent+ only", () => {
    expect(canSendMessages("owner")).toBe(true);
    expect(canSendMessages("admin")).toBe(true);
    expect(canSendMessages("supervisor")).toBe(true);
    expect(canSendMessages("agent")).toBe(true);
    expect(canSendMessages("viewer")).toBe(false);
  });

  it("seller does not inherit any CRM capability", () => {
    expect(canManageMembers("seller")).toBe(false);
    expect(canSupervise("seller")).toBe(false);
    expect(canEditSettings("seller")).toBe(false);
    expect(canSendMessages("seller")).toBe(false);
    expect(canDeleteAccount("seller")).toBe(false);
    expect(canTransferOwnership("seller")).toBe(false);
  });

  it("canViewOnly: viewer only", () => {
    expect(canViewOnly("owner")).toBe(false);
    expect(canViewOnly("admin")).toBe(false);
    expect(canViewOnly("supervisor")).toBe(false);
    expect(canViewOnly("agent")).toBe(false);
    expect(canViewOnly("viewer")).toBe(true);
    expect(canViewOnly("seller")).toBe(false);
  });

  it("canDeleteAccount: owner only", () => {
    expect(canDeleteAccount("owner")).toBe(true);
    expect(canDeleteAccount("admin")).toBe(false);
    expect(canDeleteAccount("supervisor")).toBe(false);
    expect(canDeleteAccount("agent")).toBe(false);
    expect(canDeleteAccount("viewer")).toBe(false);
  });

  it("canTransferOwnership: owner only", () => {
    expect(canTransferOwnership("owner")).toBe(true);
    expect(canTransferOwnership("admin")).toBe(false);
    expect(canTransferOwnership("supervisor")).toBe(false);
    expect(canTransferOwnership("agent")).toBe(false);
    expect(canTransferOwnership("viewer")).toBe(false);
  });
});
