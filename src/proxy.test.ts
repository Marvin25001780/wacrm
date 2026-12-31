import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// --- Scenario knobs the mock reads -----------------------------------------
// `mockUser`         — what getUser() resolves to (a refreshed session → user,
//                      or null for the logged-out path).
// `refreshedCookies` — cookies Supabase writes via setAll() during getUser(),
//                      i.e. the freshly *rotated* auth token. The whole point
//                      of the test is that these must survive onto whatever
//                      response the proxy returns — including redirects.
// `rpcHandler`       — per-test response for `resolve_account_by_slug` /
//                      `switch_active_account`.
let mockUser: { id: string } | null = null;
let refreshedCookies: Array<{
  name: string;
  value: string;
  options: Record<string, unknown>;
}> = [];
let rpcHandler: (
  fn: string,
  args: Record<string, unknown>,
) => Promise<{ data: unknown; error: unknown }> = async () => ({
  data: [],
  error: null,
});
let rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];

vi.mock("@supabase/ssr", () => ({
  createServerClient: (
    _url: string,
    _key: string,
    opts: {
      cookies: { setAll: (c: typeof refreshedCookies) => void };
    },
  ) => ({
    auth: {
      // Mirrors real auth-js: an expired access token is transparently
      // refreshed inside getUser(), which rotates the refresh token and
      // pushes the new cookies through setAll() before resolving.
      getUser: async () => {
        if (refreshedCookies.length) opts.cookies.setAll(refreshedCookies);
        return { data: { user: mockUser } };
      },
    },
    rpc: async (fn: string, args: Record<string, unknown>) => {
      rpcCalls.push({ fn, args });
      return rpcHandler(fn, args);
    },
  }),
}));

// Imported after the mock is registered.
const { proxy } = await import("./proxy");

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://test.supabase.co";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
  delete process.env.NEXT_PUBLIC_ROOT_DOMAIN;
  mockUser = null;
  refreshedCookies = [];
  rpcCalls = [];
  rpcHandler = async () => ({ data: [], error: null });
});

afterEach(() => vi.clearAllMocks());

const ROTATED = {
  name: "sb-test-auth-token",
  value: "rotated-refresh-token",
  options: { path: "/", httpOnly: true },
};

describe("proxy — refreshed auth cookies survive redirects", () => {
  it("carries the rotated token when redirecting a signed-in user off /login", async () => {
    mockUser = { id: "user-1" };
    refreshedCookies = [ROTATED];

    const res = await proxy(
      new NextRequest("https://app.test/login"),
    );

    // Redirect to /dashboard…
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("/dashboard");
    // …and the rotated cookie MUST ride along, otherwise the browser keeps
    // replaying the now-consumed refresh token and the session wedges until
    // the user manually clears cookies.
    expect(res.cookies.get(ROTATED.name)?.value).toBe(ROTATED.value);
  });

  it("carries the rotated token when redirecting an unauth user to /login", async () => {
    mockUser = null;
    // Even on the logged-out path getUser() may emit cookie writes (e.g.
    // clearing a dead session); those must not be dropped on the redirect.
    refreshedCookies = [{ ...ROTATED, value: "cleared" }];

    const res = await proxy(
      new NextRequest("https://app.test/dashboard"),
    );

    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("/login");
    expect(res.cookies.get(ROTATED.name)?.value).toBe("cleared");
  });

  it("redirects a signed-in user with an invite token to /join/<token>", async () => {
    mockUser = { id: "user-1" };
    refreshedCookies = [ROTATED];

    const res = await proxy(
      new NextRequest("https://app.test/login?invite=abc123"),
    );

    expect(res.headers.get("location")).toContain("/join/abc123");
    expect(res.cookies.get(ROTATED.name)?.value).toBe(ROTATED.value);
  });

  it("passes through (no redirect) for a signed-in user on a protected page", async () => {
    mockUser = { id: "user-1" };
    refreshedCookies = [ROTATED];

    const res = await proxy(
      new NextRequest("https://app.test/dashboard"),
    );

    // No redirect — the normal NextResponse.next() already carries cookies.
    expect(res.headers.get("location")).toBeNull();
    expect(res.cookies.get(ROTATED.name)?.value).toBe(ROTATED.value);
  });
});

const TENANT_ID = "11111111-1111-4111-8111-111111111111";

function tenantRow(overrides: Record<string, unknown> = {}) {
  return {
    account_id: TENANT_ID,
    account_name: "Centro 1",
    account_slug: "centro-1",
    is_member: true,
    role: "owner",
    is_active: true,
    ...overrides,
  };
}

describe("proxy — subdominios por negocio", () => {
  it("resuelve el negocio por slug y deja pasar al miembro con cuenta activa", async () => {
    mockUser = { id: "user-1" };
    refreshedCookies = [ROTATED];
    rpcHandler = async (fn) =>
      fn === "resolve_account_by_slug"
        ? { data: [tenantRow()], error: null }
        : { data: null, error: null };

    const res = await proxy(
      new NextRequest("https://centro-1.nexusbpo.space/dashboard"),
    );

    expect(res.headers.get("location")).toBeNull();
    expect(res.cookies.get(ROTATED.name)?.value).toBe(ROTATED.value);
    expect(rpcCalls).toEqual([
      { fn: "resolve_account_by_slug", args: { p_slug: "centro-1" } },
    ]);
  });

  it("activa el negocio cuando el miembro entra por su subdominio", async () => {
    mockUser = { id: "user-1" };
    rpcHandler = async (fn) => {
      if (fn === "resolve_account_by_slug") {
        return { data: [tenantRow({ is_active: false })], error: null };
      }
      return { data: null, error: null };
    };

    const res = await proxy(
      new NextRequest("https://centro-1.nexusbpo.space/inbox"),
    );

    expect(res.headers.get("location")).toBeNull();
    expect(rpcCalls).toEqual([
      { fn: "resolve_account_by_slug", args: { p_slug: "centro-1" } },
      { fn: "switch_active_account", args: { p_account_id: TENANT_ID } },
    ]);
  });

  it("redirige la raíz del subdominio al dashboard del miembro y conserva cookies rotadas", async () => {
    mockUser = { id: "user-1" };
    refreshedCookies = [ROTATED];
    rpcHandler = async () => ({ data: [tenantRow()], error: null });

    const res = await proxy(
      new NextRequest("https://centro-1.nexusbpo.space/"),
    );

    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("/dashboard");
    expect(res.cookies.get(ROTATED.name)?.value).toBe(ROTATED.value);
  });

  it("devuelve 404 si el slug no existe (HTML en páginas, JSON en API)", async () => {
    mockUser = { id: "user-1" };
    rpcHandler = async () => ({ data: [], error: null });

    const page = await proxy(
      new NextRequest("https://no-existe.nexusbpo.space/dashboard"),
    );
    expect(page.status).toBe(404);
    expect(page.headers.get("content-type")).toContain("text/html");

    const api = await proxy(
      new NextRequest("https://no-existe.nexusbpo.space/api/contacts"),
    );
    expect(api.status).toBe(404);
    expect(api.headers.get("content-type")).toContain("application/json");
    expect(await api.json()).toMatchObject({ error: expect.any(String) });
  });

  it("devuelve 503 si la migración 165 aún no está aplicada", async () => {
    mockUser = { id: "user-1" };
    rpcHandler = async () => ({
      data: null,
      error: { code: "PGRST202", message: "function not found" },
    });

    const res = await proxy(
      new NextRequest("https://centro-1.nexusbpo.space/dashboard"),
    );

    expect(res.status).toBe(503);
  });

  it("bloquea con 403 a un usuario autenticado que no pertenece al negocio", async () => {
    mockUser = { id: "outsider" };
    rpcHandler = async () => ({
      data: [tenantRow({ is_member: false, role: null, is_active: false })],
      error: null,
    });

    const page = await proxy(
      new NextRequest("https://centro-1.nexusbpo.space/dashboard"),
    );
    expect(page.status).toBe(403);
    expect(page.headers.get("location")).toBeNull();

    const api = await proxy(
      new NextRequest("https://centro-1.nexusbpo.space/api/contacts"),
    );
    expect(api.status).toBe(403);
    expect(await api.json()).toMatchObject({ error: expect.any(String) });

    // La invitación y su redención siguen accesibles.
    const join = await proxy(
      new NextRequest("https://centro-1.nexusbpo.space/join/tok123"),
    );
    expect(join.status).toBe(200);
    expect(join.headers.get("location")).toBeNull();
  });

  it("para un visitante anónimo, la raíz va a /login y /signup exige invitación", async () => {
    mockUser = null;
    refreshedCookies = [ROTATED];
    rpcHandler = async () => ({
      data: [
        tenantRow({
          is_member: false,
          role: null,
          is_active: false,
        }),
      ],
      error: null,
    });

    const root = await proxy(
      new NextRequest("https://centro-1.nexusbpo.space/"),
    );
    expect(root.status).toBe(307);
    expect(root.headers.get("location")).toContain("/login");
    expect(root.cookies.get(ROTATED.name)?.value).toBe(ROTATED.value);

    const signup = await proxy(
      new NextRequest("https://centro-1.nexusbpo.space/signup"),
    );
    expect(signup.status).toBe(307);
    expect(signup.headers.get("location")).toContain("/login");

    const inviteSignup = await proxy(
      new NextRequest("https://centro-1.nexusbpo.space/signup?invite=abc"),
    );
    expect(inviteSignup.status).toBe(200);
    expect(inviteSignup.headers.get("location")).toBeNull();
  });

  it("no consulta el negocio en rutas públicas del subdominio", async () => {
    mockUser = null;
    rpcHandler = async () => {
      throw new Error("no debería llamarse el RPC");
    };

    for (const path of ["/portal/abc", "/pagar/abc", "/webchat/tok", "/chatear"]) {
      const res = await proxy(
        new NextRequest(`https://centro-1.nexusbpo.space${path}`),
      );
      expect(res.status).toBe(200);
      expect(res.headers.get("location")).toBeNull();
    }
    expect(rpcCalls).toEqual([]);
  });

  it("no interfiere con hosts ajenos al dominio base", async () => {
    mockUser = { id: "user-1" };
    rpcHandler = async () => {
      throw new Error("no debería llamarse el RPC");
    };

    const res = await proxy(
      new NextRequest("https://app.vercel-preview.test/dashboard"),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
  });
});

describe("proxy - bloqueo de páginas del CRM sin sesión", () => {
  it("redirige a /login cualquier módulo del CRM o admin sin sesión", async () => {
    mockUser = null;
    const rutas = [
      "/dashboard",
      "/atc",
      "/cobranza",
      "/soporte",
      "/telefonia",
      "/pos",
      "/pos/ventas",
      "/drostig-admin",
      "/metrics",
      "/audit",
    ];
    for (const ruta of rutas) {
      const res = await proxy(new NextRequest(`https://nexusbpo.space${ruta}`));
      expect(res.status).toBe(307);
      expect(res.headers.get("location")).toContain("/login");
    }
  });

  it("deja pasar las páginas públicas y archivos estáticos sin sesión", async () => {
    mockUser = null;
    const publicas = [
      "/",
      "/login",
      "/signup",
      "/portal/abc",
      "/pagar/abc",
      "/webchat/tok",
      "/chatear",
      "/drostig",
      "/robots.txt",
      "/sitemap.xml",
      "/manifest.webmanifest",
    ];
    for (const ruta of publicas) {
      const res = await proxy(new NextRequest(`https://nexusbpo.space${ruta}`));
      expect(res.status).toBe(200);
      expect(res.headers.get("location")).toBeNull();
    }
  });
});
