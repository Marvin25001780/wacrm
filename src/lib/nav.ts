// ============================================================
// Configuración de navegación principal del CRM — fuente única.
//
// La consumen la barra lateral (para pintar los enlaces) y el
// encabezado (para derivar el título de la página). Mantener una
// sola lista evita que ambas superficies se desincronicen: antes el
// encabezado tenía su propio mapa de títulos y se olvidó de
// `/metrics`, así que esa sección mostraba "Panel".
//
// Estructura agrupada por intención de uso para reducir la carga
// cognitiva: lo operativo queda visible, lo secundario va dentro de
// grupos colapsables.
// ============================================================

import {
  BarChart3,
  Bell,
  BookOpen,
  Bot,
  Brain,
  Building2,
  CalendarDays,
  CalendarCheck,
  CalendarClock,
  Filter,
  FolderKanban,
  Gauge,
  GitBranch,
  HandCoins,
  History,
  Landmark,
  Layers,
  LayoutDashboard,
  LifeBuoy,
  Mail,
  MessageSquare,
  MessagesSquare,
  Paperclip,
  Phone,
  PhoneCall,
  PhoneMissed,
  Radio,
  Receipt,
  ScrollText,
  Settings,
  Share2,
  ShoppingCart,
  Smartphone,
  StickyNote,
  Target,
  TrendingUp,
  Upload,
  Users,
  Wallet,
  Workflow,
  Zap,
} from "lucide-react";

import type { AccountRole } from "@/lib/auth/roles";

export interface NavItem {
  href: string;
  label: string;
  icon: typeof LayoutDashboard;
  /**
   * When true, the nav row renders a small "Beta" chip after the label.
   * Purely informational — doesn't affect routing or access.
   */
  beta?: boolean;
  /**
   * If present, the item renders as an expandable group in the sidebar
   * with nested children (indented on desktop).
   */
  children?: NavItem[];
  /**
   * Minimum role required to see this item. Uses the same hierarchy as
   * `hasMinRole`: omitting the field means visible to everyone (including
   * viewers); "agent" means agent/admin/owner; "admin" means admin/owner.
   */
  minRole?: AccountRole;
  /**
   * When true, the row opens the destination in its own window/tab instead
   * of navigating the CRM. Used by the POS so the CRM stays where it was.
   */
  newWindow?: boolean;
  /**
   * Only mark the row active on an exact path match. Section-root pages
   * (`/cobranza`) share their href with the group, so without this the
   * row would also light up on every child route.
   */
  exact?: boolean;
  /**
   * Abre el grupo en la primera carga, sin esperar a que una ruta hija
   * esté activa. Se usa en la sección que el negocio usa a diario.
   */
  defaultOpen?: boolean;
}

// ------------------------------------------------------------
// 1. Cobranza — el centro de este negocio.
//
// Va primero en la barra. Dentro del grupo, el orden sigue la jornada
// real del equipo: panel → consola → supervisión → analítica, y luego
// la carga administrativa de la cartera.
// ------------------------------------------------------------
const cobranzaNav: NavItem = {
  href: "/cobranza",
  label: "Cobranza",
  icon: HandCoins,
  minRole: "agent",
  defaultOpen: true,
  children: [
    // El panel de cobranza es la portada de la sección; va primero y solo
    // se marca activo en su ruta exacta (ver `exact`).
    { href: "/cobranza", label: "Panel", icon: LayoutDashboard, minRole: "agent", exact: true },
    { href: "/cobranza/consola", label: "Consola", icon: PhoneCall, minRole: "agent" },
    { href: "/cobranza/agenda", label: "Agenda", icon: CalendarDays, minRole: "agent" },
    { href: "/cobranza/supervision", label: "Supervisión", icon: Gauge, minRole: "supervisor" },
    { href: "/cobranza/reportes", label: "Analítica", icon: BarChart3, minRole: "supervisor" },
    { href: "/cobranza/cartera", label: "Cartera", icon: Users, minRole: "agent" },
    { href: "/cobranza/pagos", label: "Carga de pagos", icon: Wallet, minRole: "admin" },
    { href: "/cobranza/comprobantes", label: "Comprobantes", icon: Receipt, minRole: "admin" },
    { href: "/cobranza/conciliacion", label: "Conciliación", icon: Landmark, minRole: "admin" },
    { href: "/cobranza/cierre", label: "Cierre diario", icon: CalendarCheck, minRole: "admin" },
    { href: "/cobranza/importar", label: "Carga masiva", icon: Upload, minRole: "admin" },
    { href: "/cobranza/configuracion", label: "Políticas", icon: Settings, minRole: "admin" },
  ],
};

// ------------------------------------------------------------
// 2. Comunicación telefónica — el canal de gestión de cobranza.
//    Antes eran seis filas sueltas en la raíz de la barra.
// ------------------------------------------------------------
const telefoniaNav: NavItem = {
  href: "/telefonia",
  label: "Comunicación telefónica",
  icon: Phone,
  minRole: "agent",
  children: [
    { href: "/telefonia/operacion", label: "Operación en vivo", icon: Gauge, minRole: "supervisor" },
    { href: "/telefonia/llamadas", label: "Historial de llamadas", icon: PhoneCall, minRole: "agent" },
    { href: "/telefonia/devoluciones", label: "Devoluciones", icon: PhoneMissed, minRole: "agent" },
    { href: "/telefonia/campanas", label: "Campañas salientes", icon: Radio, minRole: "agent" },
    { href: "/telefonia/reportes", label: "Reportes de llamadas", icon: BarChart3, minRole: "supervisor" },
    { href: "/telefonia/adherencia", label: "Adherencia (WEM)", icon: CalendarCheck, minRole: "supervisor" },
  ],
};

// ------------------------------------------------------------
// 3. Comunicaciones — canales escritos y campañas.
// ------------------------------------------------------------
const comunicacionesNav: NavItem = {
  href: "/channels",
  label: "Comunicaciones",
  icon: MessagesSquare,
  minRole: "admin",
  children: [
    { href: "/channels", label: "Canales", icon: Share2, minRole: "admin" },
    { href: "/sms", label: "SMS", icon: Smartphone, minRole: "admin" },
    { href: "/broadcasts", label: "Campañas", icon: Radio, minRole: "admin" },
    { href: "/chat", label: "Chat interno", icon: MessagesSquare, minRole: "admin" },
    { href: "/notifications", label: "Notificaciones", icon: Bell, minRole: "admin" },
  ],
};

// ------------------------------------------------------------
// 4. Flujos — automatización e IA.
// ------------------------------------------------------------
const flujosNav: NavItem = {
  href: "/flows",
  label: "Flujos",
  icon: Workflow,
  minRole: "admin",
  children: [
    { href: "/flows/bots", label: "Bots", icon: Bot, minRole: "admin" },
    { href: "/automations", label: "Automatizaciones", icon: Zap, minRole: "admin" },
    { href: "/flows/agentes-ia", label: "Agentes de IA", icon: Brain, minRole: "admin" },
  ],
};

// ------------------------------------------------------------
// 5. CRM — contactos, empresas y venta.
// ------------------------------------------------------------
const crmNav: NavItem = {
  href: "/contacts",
  label: "CRM",
  icon: Users,
  children: [
    { href: "/contacts", label: "Contactos", icon: Users },
    { href: "/organizations", label: "Empresas", icon: Building2, minRole: "admin" },
    { href: "/leads", label: "Leads", icon: Target },
    { href: "/pipelines", label: "Pipelines", icon: GitBranch },
    { href: "/pos", label: "POS", icon: ShoppingCart, minRole: "agent", newWindow: true },
  ],
};

// ------------------------------------------------------------
// 6. ATC y Soporte — atención al cliente y mesa de ayuda.
//
// La bandeja vive en `/inbox` (compartida con el resto del CRM);
// el centro ATC la resume y añade colas y escalamientos.
// ------------------------------------------------------------
const atcNav: NavItem = {
  href: "/atc",
  label: "ATC y Soporte",
  icon: LifeBuoy,
  minRole: "agent",
  children: [
    { href: "/atc", label: "Centro ATC", icon: LayoutDashboard, minRole: "agent", exact: true },
    { href: "/atc/colas", label: "Colas y escalamientos", icon: Layers, minRole: "agent" },
    { href: "/atc/metricas", label: "Métricas ATC", icon: BarChart3, minRole: "agent" },
    { href: "/atc/conocimiento", label: "Conocimiento", icon: BookOpen, minRole: "agent" },
    { href: "/atc/wfm", label: "WFM y cobertura", icon: CalendarClock, minRole: "supervisor" },
    { href: "/atc/supervision", label: "Supervisión en vivo", icon: Gauge, minRole: "supervisor" },
    { href: "/soporte", label: "Tickets de soporte", icon: LifeBuoy, minRole: "agent" },
  ],
};

// ------------------------------------------------------------
// 7. Operaciones — gestión diaria del trabajo.
// ------------------------------------------------------------
const operacionesNav: NavItem = {
  href: "/calendar",
  label: "Operaciones",
  icon: CalendarCheck,
  minRole: "admin",
  children: [
    { href: "/calendar", label: "Calendario", icon: CalendarDays, minRole: "admin" },
    { href: "/activities", label: "Actividades", icon: CalendarCheck, minRole: "admin" },
    { href: "/spaces", label: "Espacios", icon: FolderKanban, minRole: "admin" },
    { href: "/notes", label: "Notas internas", icon: StickyNote, minRole: "admin" },
    { href: "/attachments", label: "Adjuntos", icon: Paperclip, minRole: "admin" },
    { href: "/timeline", label: "Timeline", icon: History, minRole: "admin" },
  ],
};

// ------------------------------------------------------------
// 7. Analítica — métricas del negocio y control.
// ------------------------------------------------------------
const analiticaNav: NavItem = {
  href: "/metrics",
  label: "Analítica general",
  icon: BarChart3,
  minRole: "supervisor",
  children: [
    { href: "/metrics", label: "Métricas", icon: TrendingUp, minRole: "supervisor" },
    { href: "/metrics/ventas", label: "Ventas", icon: ShoppingCart, minRole: "admin" },
    { href: "/metrics/llamadas", label: "Llamadas", icon: PhoneCall, minRole: "supervisor" },
    { href: "/metrics/rendimiento", label: "Rendimiento", icon: Gauge, minRole: "supervisor" },
    { href: "/productivity", label: "Productividad", icon: Gauge, minRole: "supervisor" },
    { href: "/segments", label: "Segmentos", icon: Filter, minRole: "admin" },
    { href: "/audit", label: "Auditoría", icon: ScrollText, minRole: "admin" },
  ],
};

// ------------------------------------------------------------
// Navegación completa — orden de uso diario.
//
// Panel (resumen del negocio) → Cobranza (trabajo del día) →
// Bandeja → Comunicación telefónica → el resto.
// ------------------------------------------------------------
export const navItems: NavItem[] = [
  { href: "/dashboard", label: "Panel", icon: LayoutDashboard, minRole: "admin" },
  cobranzaNav,
  { href: "/inbox", label: "Bandeja de entrada", icon: MessageSquare },
  atcNav,
  { href: "/email", label: "Correo", icon: Mail, minRole: "agent" },
  telefoniaNav,
  flujosNav,
  crmNav,
  operacionesNav,
  comunicacionesNav,
  analiticaNav,
];

export const bottomNavItems: NavItem[] = [
  { href: "/settings", label: "Configuración", icon: Settings },
];

// ------------------------------------------------------------
// Role-based navigation filtering.
// ------------------------------------------------------------

import { hasMinRole } from "@/lib/auth/roles";
import { isModuleEnabled, moduleKeyForPath } from "@/lib/modules";

/**
 * Returns true if `role` satisfies the item's `minRole` requirement.
 * Items with no `minRole` are visible to everyone.
 */
function isNavItemVisible(item: NavItem, role: AccountRole): boolean {
  return !item.minRole || hasMinRole(role, item.minRole);
}

/**
 * Recursively filter nav items by role and enabled modules. Groups
 * whose `minRole` is not met — or whose module is disabled for the
 * workspace — are dropped entirely; children are filtered
 * independently so a group can be visible while some of its children
 * are hidden.
 */
function filterNavItems(
  items: NavItem[],
  role: AccountRole,
  enabledModules?: readonly string[] | null,
): NavItem[] {
  return items
    .filter(
      (item) =>
        isNavItemVisible(item, role) &&
        isModuleEnabled(enabledModules, moduleKeyForPath(item.href)),
    )
    .map((item) =>
      item.children
        ? {
            ...item,
            children: filterNavItems(item.children, role, enabledModules),
          }
        : item,
    );
}

/** Main nav items visible to the given role.
 *  Viewers see the full navigation (read-only browsing).
 */
export function navItemsForRole(
  role: AccountRole,
  enabledModules?: readonly string[] | null,
): NavItem[] {
  // El vendedor de Drostig (seller) no pertenece al CRM: su único
  // destino es el POS/marketplace (`/pos/vender`). Sin navegación CRM.
  if (role === "seller") return [];
  if (role === "viewer")
    return filterNavItems(navItems, "viewer", enabledModules);
  return filterNavItems(navItems, role, enabledModules);
}

/** Bottom nav items visible to the given role.
 *  Viewers see the full navigation (read-only browsing).
 */
export function bottomNavItemsForRole(
  role: AccountRole,
  enabledModules?: readonly string[] | null,
): NavItem[] {
  if (role === "seller") return [];
  if (role === "viewer")
    return filterNavItems(bottomNavItems, "viewer", enabledModules);
  return filterNavItems(bottomNavItems, role, enabledModules);
}

/**
 * Find the minimum role required for a path. Checks exact matches first,
 * then prefix matches (so `/contacts/123` inherits `/contacts`).
 * Returns `undefined` if the path is not governed by the nav map.
 */
export function minRoleForPath(pathname: string): AccountRole | undefined {
  const flatten = (items: NavItem[]): NavItem[] =>
    items.flatMap((item) => [
      item,
      ...(item.children ? flatten(item.children) : []),
    ]);
  const all = [...flatten(navItems), ...bottomNavItems];

  const exact = all.find((item) => item.href === pathname);
  if (exact?.minRole) return exact.minRole;

  const byPrefix = all.find((item) => pathname.startsWith(`${item.href}/`));
  return byPrefix?.minRole;
}

/**
 * Título que muestra el encabezado para una ruta.
 *
 * Coincidencia exacta primero (p. ej. `/receivables/reports` →
 * "Reportes de cartera") y, si no, por prefijo de segmento (p. ej.
 * `/metrics/rendimiento` → "Métricas", `/contacts/123` → "Contactos").
 * Cae a "Panel" para rutas desconocidas, igual que antes.
 */
export function pageTitleFor(pathname: string): string {
  const found = findNavEntry(pathname);
  return found?.item.label ?? "Panel";
}

/**
 * Entrada de navegación que corresponde a una ruta. Coincidencia
 * exacta primero y, si no, el prefijo MÁS ESPECÍFICO: sin esto
 * `/cobranza/cartera/abc` caía en el grupo `/cobranza` y el encabezado
 * decía "Cobranza" en vez de "Cartera".
 */
function findNavEntry(
  pathname: string,
): { item: NavItem; section?: string } | undefined {
  const all = flattenNavWithSection();
  const exact = all.find(({ item }) => item.href === pathname);
  if (exact) return exact;

  let best: { item: NavItem; section?: string } | undefined;
  for (const entry of all) {
    if (!pathname.startsWith(`${entry.item.href}/`)) continue;
    if (!best || entry.item.href.length > best.item.href.length) best = entry;
  }
  return best;
}

function flattenNavWithSection(): Array<{ item: NavItem; section?: string }> {
  const flatten = (
    items: NavItem[],
    section?: string,
  ): Array<{ item: NavItem; section?: string }> =>
    items.flatMap((item) => [
      { item, section },
      ...(item.children ? flatten(item.children, item.label) : []),
    ]);
  return [...flatten(navItems), ...flatten(bottomNavItems)];
}

/**
 * Ruta desglosada para el encabezado: sección padre (solo cuando
 * aporta contexto distinto al título) y título de la página.
 */
export function navTrailFor(pathname: string): {
  section?: string;
  title: string;
} {
  const found = findNavEntry(pathname);
  if (!found) return { title: "Panel" };
  const section =
    found.section && found.section !== found.item.label
      ? found.section
      : undefined;
  return { section, title: found.item.label };
}
