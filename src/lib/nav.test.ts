import { describe, expect, it } from "vitest";

import {
  minRoleForPath,
  navItemsForRole,
  navTrailFor,
  type NavItem,
} from "./nav";

/**
 * La barra es la superficie que más se usa a diario: si un grupo
 * desaparece por rol o por módulo, el equipo pierde el acceso a una
 * sección sin ver un error. Estas pruebas fijan el orden y la
 * visibilidad acordados para el negocio de cobranza.
 */

// Todos los módulos del catálogo, para probar la barra completa.
const ALL_MODULES = [
  "dashboard",
  "inbox",
  "telephony",
  "pos",
  "email",
  "contacts",
  "leads",
  "pipelines",
  "communications",
  "flows",
  "operations",
  "analytics",
  "collections",
];

const labels = (items: NavItem[]) => items.map((item) => item.label);

const group = (items: NavItem[], label: string) => {
  const found = items.find((item) => item.label === label);
  if (!found || !found.children) {
    throw new Error(`No se encontró el grupo "${label}"`);
  }
  return found;
};

describe("barra de navegación de cobranza", () => {
  it("abre con Cobranza justo después del Panel", () => {
    const admin = navItemsForRole("admin", ALL_MODULES);
    expect(labels(admin).slice(0, 3)).toEqual([
      "Panel",
      "Cobranza",
      "Bandeja de entrada",
    ]);

    // El agente no ve el Panel (admin-only): Cobranza es su primera fila.
    const agent = navItemsForRole("agent", ALL_MODULES);
    expect(labels(agent)[0]).toBe("Cobranza");
  });

  it("el grupo Cobranza sigue la jornada del equipo", () => {
    const admin = group(navItemsForRole("admin", ALL_MODULES), "Cobranza");
    expect(labels(admin.children!)).toEqual([
      "Panel",
      "Consola",
      "Agenda",
      "Supervisión",
      "Analítica",
      "Cartera",
      "Carga de pagos",
      "Comprobantes",
      "Conciliación",
      "Cierre diario",
      "Carga masiva",
      "Políticas",
    ]);
    expect(admin.children!.find((item) => item.label === "Analítica")?.href).toBe(
      "/cobranza/reportes",
    );
  });

  it("el agente solo ve las pantallas que puede abrir", () => {
    const agent = group(navItemsForRole("agent", ALL_MODULES), "Cobranza");
    expect(labels(agent.children!)).toEqual(["Panel", "Consola", "Agenda", "Cartera"]);
  });

  it("el supervisor suma supervisión y analítica sin ver la configuración", () => {
    const supervisor = group(
      navItemsForRole("supervisor", ALL_MODULES),
      "Cobranza",
    );
    expect(labels(supervisor.children!)).toEqual([
      "Panel",
      "Consola",
      "Agenda",
      "Supervisión",
      "Analítica",
      "Cartera",
    ]);
  });

  it("agrupa la telefonía en un submenú en vez de seis filas", () => {
    const admin = group(
      navItemsForRole("admin", ALL_MODULES),
      "Comunicación telefónica",
    );
    expect(labels(admin.children!)).toEqual([
      "Operación en vivo",
      "Historial de llamadas",
      "Devoluciones",
      "Campañas salientes",
      "Reportes de llamadas",
      "Adherencia (WEM)",
    ]);

    // Sin filas sueltas de telefonía en la raíz.
    expect(labels(navItemsForRole("admin", ALL_MODULES))).not.toContain(
      "Telefonía",
    );
  });

  it("no pierde el acceso a Correo cuando telefonía está apagada", () => {
    const nav = navItemsForRole("agent", ["email", "collections"]);
    expect(labels(nav)).toEqual(["Cobranza", "Correo"]);
  });

  it("con solo cobranza habilitada deja una sola sección", () => {
    const nav = navItemsForRole("admin", ["collections"]);
    expect(labels(nav)).toEqual(["Cobranza"]);
    expect(nav[0].children).toHaveLength(12);
  });

  it("el encabezado muestra sección y título", () => {
    expect(navTrailFor("/cobranza/reportes")).toEqual({
      section: "Cobranza",
      title: "Analítica",
    });
    expect(navTrailFor("/telefonia/llamadas")).toEqual({
      section: "Comunicación telefónica",
      title: "Historial de llamadas",
    });
    expect(navTrailFor("/email")).toEqual({ title: "Correo" });
    expect(navTrailFor("/cobranza/cartera/abc")).toEqual({
      section: "Cobranza",
      title: "Cartera",
    });
  });

  it("el guardia de rutas respeta el rol de cada pantalla", () => {
    expect(minRoleForPath("/cobranza/consola")).toBe("agent");
    expect(minRoleForPath("/cobranza/supervision")).toBe("supervisor");
    expect(minRoleForPath("/cobranza/reportes")).toBe("supervisor");
    expect(minRoleForPath("/telefonia/campanas")).toBe("agent");
    expect(minRoleForPath("/telefonia/reportes")).toBe("supervisor");
    expect(minRoleForPath("/atc/supervision")).toBe("supervisor");
    expect(minRoleForPath("/email")).toBe("agent");
    expect(minRoleForPath("/metrics/ventas")).toBe("admin");
  });

  it("una misma ruta nunca exige dos roles distintos", () => {
    // Un grupo y su hijo comparten href (`/cobranza`, `/contacts`…). Si
    // uno declarara otro minRole, el guardia tomaría el primero y podría
    // abrir o cerrar la pantalla de más.
    const byHref = new Map<string, Set<string | undefined>>();
    const walk = (items: NavItem[]) => {
      for (const item of items) {
        const roles = byHref.get(item.href) ?? new Set<string | undefined>();
        roles.add(item.minRole);
        byHref.set(item.href, roles);
        if (item.children) walk(item.children);
      }
    };
    walk(navItemsForRole("admin", ALL_MODULES));

    for (const [href, roles] of byHref) {
      expect(roles.size, `${href} declara roles distintos`).toBe(1);
    }
  });
});
