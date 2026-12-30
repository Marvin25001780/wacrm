import { describe, expect, it } from "vitest";

import {
  DEFAULT_ROOT_DOMAIN,
  buildTenantHost,
  extractTenantSlug,
  isDrostigHost,
  isPublicTenantPath,
  isValidAccountSlug,
  normalizeAccountSlug,
  normalizeRootDomain,
} from "./subdomains";

describe("normalizeRootDomain", () => {
  it("cae en el dominio por defecto cuando está vacío", () => {
    expect(normalizeRootDomain(undefined)).toBe(DEFAULT_ROOT_DOMAIN);
    expect(normalizeRootDomain("")).toBe(DEFAULT_ROOT_DOMAIN);
  });

  it("limpia esquema, puerto, ruta y puntos", () => {
    expect(normalizeRootDomain("https://Cliente.NexusBPO.space.:443/x")).toBe(
      "cliente.nexusbpo.space",
    );
  });
});

describe("isValidAccountSlug", () => {
  it("acepta minúsculas, números y guiones intermedios", () => {
    expect(isValidAccountSlug("centro-1")).toBe(true);
    expect(isValidAccountSlug("ab")).toBe(true);
    expect(isValidAccountSlug("a".repeat(32))).toBe(true);
    expect(isValidAccountSlug("  Empresa-1  ")).toBe(true);
  });

  it("rechaza formatos inválidos", () => {
    expect(isValidAccountSlug("a")).toBe(false);
    expect(isValidAccountSlug("")).toBe(false);
    expect(isValidAccountSlug("-empresa")).toBe(false);
    expect(isValidAccountSlug("empresa-")).toBe(false);
    expect(isValidAccountSlug("empresa_1")).toBe(false);
    expect(isValidAccountSlug("empresa.1")).toBe(false);
    expect(isValidAccountSlug("a".repeat(33))).toBe(false);
    expect(isValidAccountSlug("ñandú")).toBe(false);
  });

  it("rechaza slugs reservados", () => {
    expect(isValidAccountSlug("www")).toBe(false);
    expect(isValidAccountSlug("api")).toBe(false);
    expect(isValidAccountSlug("cliente")).toBe(false);
    expect(isValidAccountSlug("soporte")).toBe(false);
    expect(isValidAccountSlug("drostig")).toBe(false);
  });

  it("normaliza espacios y mayúsculas", () => {
    expect(normalizeAccountSlug("  Centro-1 ")).toBe("centro-1");
  });
});

describe("extractTenantSlug", () => {
  it("extrae el slug de un subdominio de un nivel", () => {
    expect(extractTenantSlug("centro-1.nexusbpo.space", "nexusbpo.space")).toBe(
      "centro-1",
    );
    expect(extractTenantSlug("centro-1.nexusbpo.space:3000", "nexusbpo.space")).toBe(
      "centro-1",
    );
  });

  it("funciona con dominio base de varios niveles", () => {
    expect(
      extractTenantSlug("centro-1.cliente.nexusbpo.space", "cliente.nexusbpo.space"),
    ).toBe("centro-1");
    expect(extractTenantSlug("cliente.nexusbpo.space", "cliente.nexusbpo.space")).toBe(
      null,
    );
  });

  it("devuelve null para el dominio raíz, www y hosts ajenos", () => {
    expect(extractTenantSlug("nexusbpo.space", "nexusbpo.space")).toBeNull();
    expect(extractTenantSlug("www.nexusbpo.space", "nexusbpo.space")).toBeNull();
    expect(extractTenantSlug("app.vercel.app", "nexusbpo.space")).toBeNull();
    expect(extractTenantSlug("a.b.nexusbpo.space", "nexusbpo.space")).toBeNull();
    expect(extractTenantSlug("localhost:3000", "nexusbpo.space")).toBeNull();
    expect(extractTenantSlug(null, "nexusbpo.space")).toBeNull();
  });

  it("ignora subdominios que no son slugs válidos o son reservados", () => {
    expect(extractTenantSlug("api.nexusbpo.space", "nexusbpo.space")).toBeNull();
    expect(extractTenantSlug("mal_slug.nexusbpo.space", "nexusbpo.space")).toBeNull();
  });

  it("soporta localhost como dominio base en desarrollo", () => {
    expect(extractTenantSlug("demo.localhost:3000", "localhost")).toBe("demo");
  });
});

describe("buildTenantHost", () => {
  it("arma el host del negocio con el dominio raíz", () => {
    expect(buildTenantHost("centro-1", "nexusbpo.space")).toBe(
      "centro-1.nexusbpo.space",
    );
    expect(buildTenantHost(" Centro-1 ", "https://www.nexusbpo.space/")).toBe(
      "centro-1.nexusbpo.space",
    );
    expect(buildTenantHost("empresa", "cliente.nexusbpo.space")).toBe(
      "empresa.cliente.nexusbpo.space",
    );
  });
});

describe("isDrostigHost", () => {
  it("reconoce el subdominio publico de Drostig", () => {
    expect(isDrostigHost("drostig.nexusbpo.space", "nexusbpo.space")).toBe(true);
    expect(isDrostigHost("DROSTIG.nexusbpo.space:443", "nexusbpo.space")).toBe(true);
    expect(isDrostigHost("drostig.localhost:3000", "localhost")).toBe(true);
  });

  it("rechaza dominio raiz, www, negocios y hosts ajenos", () => {
    expect(isDrostigHost("nexusbpo.space", "nexusbpo.space")).toBe(false);
    expect(isDrostigHost("www.nexusbpo.space", "nexusbpo.space")).toBe(false);
    expect(isDrostigHost("centro-1.nexusbpo.space", "nexusbpo.space")).toBe(false);
    expect(isDrostigHost("drostig.otro.com", "nexusbpo.space")).toBe(false);
    expect(isDrostigHost("a.drostig.nexusbpo.space", "nexusbpo.space")).toBe(false);
    expect(isDrostigHost(null, "nexusbpo.space")).toBe(false);
  });
});

describe("isPublicTenantPath", () => {
  it("permite portal, webchat, pagos y webhooks", () => {
    expect(isPublicTenantPath("/portal/abc")).toBe(true);
    expect(isPublicTenantPath("/pagar/abc")).toBe(true);
    expect(isPublicTenantPath("/webchat/token")).toBe(true);
    expect(isPublicTenantPath("/chatear")).toBe(true);
    expect(isPublicTenantPath("/api/webhooks/evolution/1")).toBe(true);
    expect(isPublicTenantPath("/api/whatsapp/webhook")).toBe(true);
    expect(isPublicTenantPath("/api/pagar/abc")).toBe(true);
  });

  it("no considera públicas las rutas del CRM", () => {
    expect(isPublicTenantPath("/dashboard")).toBe(false);
    expect(isPublicTenantPath("/inbox")).toBe(false);
    expect(isPublicTenantPath("/portal-falso")).toBe(false);
    expect(isPublicTenantPath("/api/contacts")).toBe(false);
  });
});
