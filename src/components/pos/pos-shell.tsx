"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Boxes,
  ChartNoAxesColumn,
  ChevronRight,
  CircleHelp,
  Clock,
  DollarSign,
  FileCheck2,
  LayoutDashboard,
  Loader2,
  LogOut,
  Menu,
  RefreshCw,
  Settings,
  ShoppingCart,
  Store,
  Tags,
  Users,
  Wallet,
  X,
} from "lucide-react";

import { AuthProvider, useAuth } from "@/hooks/use-auth";
import { SessionSecurityGuard } from "@/components/auth/session-security-guard";
import { isModuleEnabled } from "@/lib/modules";
import { PosRateProvider, usePosRate } from "@/components/pos/rate-context";
import {
  PosShiftProvider,
  usePosShift,
} from "@/components/pos/shift-context";
import { PosSettingsDialog } from "@/components/pos/settings-dialog";
import type { PosSettingsSection } from "@/components/pos/settings-dialog";
import {
  PosPermissionsProvider,
  usePosPermissions,
} from "@/components/pos/permissions-context";
import { formatBs, formatUsd, round2, toNumber } from "@/lib/pos/money";
import type { PosCapability } from "@/lib/pos/permissions";

const ACCENT = "#3f3fd8";

interface NavLeaf {
  href: string;
  label: string;
  icon: typeof LayoutDashboard;
  soon?: boolean;
  capability?: PosCapability;
}

interface NavGroup {
  label: string;
  icon: typeof LayoutDashboard;
  href?: string;
  children?: NavLeaf[];
  capability?: PosCapability;
}

const NAV: NavGroup[] = [
  { href: "/pos", label: "Inicio", icon: LayoutDashboard },
  {
    label: "Ventas",
    icon: ShoppingCart,
    capability: "sell",
    children: [
      {
        href: "/pos/vender",
        label: "Vender",
        icon: ShoppingCart,
        capability: "sell",
      },
      {
        href: "/pos/ventas",
        label: "Historial",
        icon: ChartNoAxesColumn,
        capability: "sell",
      },
    ],
  },
  {
    href: "/pos/turnos",
    label: "Turnos",
    icon: Clock,
    capability: "manage_shifts",
  },
  {
    href: "/pos/facturacion",
    label: "Facturación",
    icon: FileCheck2,
    capability: "issue_invoices",
  },
  {
    href: "/pos/catalogo",
    label: "Catálogo",
    icon: Tags,
    capability: "manage_catalog",
  },
  {
    href: "/pos/inventario",
    label: "Inventario",
    icon: Boxes,
    capability: "manage_inventory",
  },
  {
    href: "/pos/marketplace",
    label: "Marketplace",
    icon: Store,
    capability: "manage_marketplace",
  },
  {
    href: "/pos/contactos",
    label: "Contactos",
    icon: Users,
    capability: "manage_customers",
  },
  {
    href: "/pos/finanzas",
    label: "Finanzas",
    icon: Wallet,
    capability: "manage_finance",
  },
  {
    href: "/pos/informes",
    label: "Informes",
    icon: ChartNoAxesColumn,
    capability: "view_reports",
  },
];

function isActive(pathname: string, href: string): boolean {
  if (href === "/pos") return pathname === "/pos";
  return pathname === href || pathname.startsWith(`${href}/`);
}

const ROUTE_CAPABILITIES: { prefix: string; capability: PosCapability }[] = [
  { prefix: "/pos/vender", capability: "sell" },
  { prefix: "/pos/ventas", capability: "sell" },
  { prefix: "/pos/turnos", capability: "manage_shifts" },
  { prefix: "/pos/facturacion", capability: "issue_invoices" },
  { prefix: "/pos/catalogo", capability: "manage_catalog" },
  { prefix: "/pos/inventario", capability: "manage_inventory" },
  { prefix: "/pos/marketplace", capability: "manage_marketplace" },
  { prefix: "/pos/contactos", capability: "manage_customers" },
  { prefix: "/pos/finanzas", capability: "manage_finance" },
  { prefix: "/pos/informes", capability: "view_reports" },
];

export function PosShell({ children }: { children: ReactNode }) {
  return (
    <AuthProvider>
      <PosRateProvider>
        <PosShiftProvider>
          <PosPermissionsProvider>
            <PosFrame>{children}</PosFrame>
          </PosPermissionsProvider>
        </PosShiftProvider>
      </PosRateProvider>
    </AuthProvider>
  );
}

function PosFrame({ children }: { children: ReactNode }) {
  const { user, loading, account, enabledModules, signOut, isSeller } = useAuth();
  const { can } = usePosPermissions();
  const { rate, refresh } = usePosRate();
  const [rateOpen, setRateOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [settingsSection, setSettingsSection] =
    useState<PosSettingsSection>("negocio");
  const pathname = usePathname();
  const router = useRouter();

  useEffect(() => {
    if (!loading && !user) router.replace("/login");
  }, [loading, user, router]);

  // El POS respeta los módulos del negocio: si se desactiva, no se
  // puede entrar ni por URL directa. El vendedor de Drostig no tiene
  // destino en el CRM (no se le redirige a /inbox): ver bloqueo abajo.
  useEffect(() => {
    if (!loading && user && !isSeller && !isModuleEnabled(enabledModules, "pos")) {
      router.replace("/inbox");
    }
  }, [loading, user, isSeller, enabledModules, router]);

  // Cada pantalla exige su capacidad. La navegación ya oculta los
  // enlaces, pero esto cubre la entrada por URL directa.
  // El vendedor de Drostig (seller) solo puede estar en `/pos/vender`.
  useEffect(() => {
    if (loading) return;
    if (isSeller) {
      if (!pathname.startsWith("/pos/vender")) {
        router.replace("/pos/vender");
      }
      return;
    }
    const rule = ROUTE_CAPABILITIES.find(
      (item) =>
        pathname === item.prefix || pathname.startsWith(`${item.prefix}/`),
    );
    if (rule && !can(rule.capability)) {
      router.replace("/pos");
    }
  }, [loading, isSeller, pathname, can, router]);

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f5f6fb]">
        <Loader2 className="h-6 w-6 animate-spin text-[#3f3fd8]" />
      </div>
    );
  }
  if (!user) return null;

  if (isSeller && !isModuleEnabled(enabledModules, "pos")) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f5f6fb] px-4">
        <div className="max-w-sm rounded-2xl border border-slate-200 bg-white p-6 text-center">
          <p className="text-sm font-bold text-slate-800">
            El POS no está habilitado para este negocio.
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Solicite al administrador que active el módulo de POS.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#f5f6fb] text-slate-800">
      <SessionSecurityGuard />
      <header className="sticky top-0 z-40 border-b border-slate-200/80 bg-white/95 backdrop-blur">
        <div className="flex h-16 items-center gap-4 px-4 sm:px-6">
          <button
            type="button"
            onClick={() => setMenuOpen(true)}
            className="rounded-lg border border-slate-200 p-2 text-slate-600 hover:bg-slate-50 lg:hidden"
            aria-label="Abrir menú"
          >
            <Menu className="h-4 w-4" />
          </button>
          <Link href="/pos" className="flex items-center gap-2">
            <span className="text-lg font-black tracking-tight text-[#3f3fd8]">
              NEXUS
            </span>
            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-slate-500">
              POS
            </span>
            <span className="ml-2 hidden text-sm font-semibold text-slate-700 sm:block">
              {account?.name ?? "Mi negocio"}
            </span>
          </Link>

          <div className="ml-auto flex items-center gap-2">
            {!isSeller ? <ShiftChip /> : null}
            <RateChip
              open={rateOpen}
              onOpenChange={setRateOpen}
              canEdit={!isSeller && can("manage_settings")}
              onOpenSettings={() => {
                setRateOpen(false);
                setSettingsSection("moneda");
                setSettingsOpen(true);
              }}
            />
            {!isSeller ? (
              <Link
                href="/inbox"
                className="hidden items-center gap-1.5 rounded-full border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 sm:flex"
              >
                <CircleHelp className="h-3.5 w-3.5" />
                Ir al CRM
              </Link>
            ) : null}
            <button
              type="button"
              onClick={() => void signOut()}
              className="rounded-full border border-slate-200 p-2 text-slate-500 hover:bg-slate-50"
              title="Cerrar sesión"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </header>

      {menuOpen ? (
        <div className="fixed inset-0 z-50 lg:hidden">
          <button
            type="button"
            onClick={() => setMenuOpen(false)}
            className="absolute inset-0 bg-slate-900/40"
            aria-label="Cerrar menú"
          />
          <div className="absolute left-0 top-0 h-full w-72 overflow-y-auto bg-white p-3 shadow-xl">
            <div className="mb-2 flex items-center justify-between px-2 py-2">
              <span className="text-sm font-black text-[#3f3fd8]">
                NEXUS <span className="text-slate-400">POS</span>
              </span>
              <button
                type="button"
                onClick={() => setMenuOpen(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"
                aria-label="Cerrar menú"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <Sidebar
              mobile
              onNavigate={() => setMenuOpen(false)}
              onOpenSettings={() => {
                setSettingsSection("negocio");
                setSettingsOpen(true);
                setMenuOpen(false);
              }}
            />
          </div>
        </div>
      ) : null}

      <div className="mx-auto flex w-full max-w-[1600px] gap-4 px-3 py-4 sm:px-5">
        <Sidebar
          onOpenSettings={() => {
            setSettingsSection("negocio");
            setSettingsOpen(true);
          }}
        />
        <main className="min-w-0 flex-1">{children}</main>
      </div>

      {!isSeller ? (
        <PosSettingsDialog
          open={settingsOpen}
          onOpenChange={setSettingsOpen}
          currentRate={rate}
          onRateSaved={() => void refresh()}
          initialSection={settingsSection}
        />
      ) : null}
    </div>
  );
}

function Sidebar({
  onOpenSettings,
  mobile = false,
  onNavigate,
}: {
  onOpenSettings: () => void;
  mobile?: boolean;
  onNavigate?: () => void;
}) {
  const pathname = usePathname();
  const { isSeller } = useAuth();
  const { can } = usePosPermissions();
  const [openSales, setOpenSales] = useState(
    pathname.startsWith("/pos/vender") || pathname.startsWith("/pos/ventas"),
  );

  const visibleNav = useMemo(
    () =>
      NAV.map((item) => {
        // Drostig: el vendedor solo ve «Vender» (sin Inicio ni Historial).
        if (isSeller && item.href === "/pos") return null;
        if (item.children) {
          const children = item.children.filter(
            (child) =>
              (!child.capability || can(child.capability)) &&
              !(isSeller && child.href === "/pos/ventas"),
          );
          if (item.capability && !can(item.capability)) return null;
          if (children.length === 0) return null;
          return { ...item, children };
        }
        if (item.capability && !can(item.capability)) return null;
        return item;
      }).filter((item): item is NavGroup => item !== null),
    [can, isSeller],
  );

  return (
    <aside className={mobile ? "w-full" : "hidden w-60 shrink-0 lg:block"}>
      <div
        className={
          mobile
            ? ""
            : "sticky top-20 rounded-2xl border border-slate-200 bg-white p-2"
        }
      >
        <nav className="space-y-0.5">
          {visibleNav.map((item) => {
            const isGroup = Boolean(item.children);
            const active = item.href ? isActive(pathname, item.href) : false;
            const groupActive = isGroup
              ? item.children!.some((child) => isActive(pathname, child.href))
              : false;

            if (isGroup) {
              return (
                <div key={item.label}>
                  <button
                    type="button"
                    onClick={() => setOpenSales((v) => !v)}
                    className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-semibold transition-colors ${
                      groupActive
                        ? "bg-[#3f3fd8] text-white"
                        : "text-slate-700 hover:bg-slate-50"
                    }`}
                  >
                    <item.icon className="h-4 w-4" />
                    {item.label}
                    <ChevronRight
                      className={`ml-auto h-4 w-4 transition-transform ${
                        openSales ? "rotate-90" : ""
                      }`}
                    />
                  </button>
                  {openSales ? (
                    <div className="ml-3 mt-1 space-y-0.5 border-l border-slate-200 pl-3">
                      {item.children!.map((child) => (
                        <Link
                          key={child.href}
                          href={child.href}
                          onClick={onNavigate}
                          className={`flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-[13px] font-medium transition-colors ${
                            isActive(pathname, child.href)
                              ? "bg-indigo-50 font-semibold text-[#3f3fd8]"
                              : "text-slate-600 hover:bg-slate-50"
                          }`}
                        >
                          <span className="h-1.5 w-1.5 rounded-full bg-current opacity-60" />
                          {child.label}
                        </Link>
                      ))}
                    </div>
                  ) : null}
                </div>
              );
            }

            const leaf = item as NavLeaf;
            if (leaf.soon) {
              return (
                <div
                  key={leaf.href}
                  className="flex cursor-not-allowed items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-medium text-slate-400"
                  title="Próximamente"
                >
                  <leaf.icon className="h-4 w-4" />
                  {leaf.label}
                  <span className="ml-auto rounded bg-slate-100 px-1.5 py-0.5 text-[9px] font-bold uppercase text-slate-400">
                    Pronto
                  </span>
                </div>
              );
            }

            return (
              <Link
                key={leaf.href}
                href={leaf.href}
                onClick={onNavigate}
                className={`flex items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-semibold transition-colors ${
                  active
                    ? "bg-[#3f3fd8] text-white"
                    : "text-slate-700 hover:bg-slate-50"
                }`}
              >
                <leaf.icon className="h-4 w-4" />
                {leaf.label}
              </Link>
            );
          })}
        </nav>

        {!isSeller ? (
          <>
            <div className="mt-3">
              <ShiftCard onNavigate={onNavigate} />
            </div>

            <div className="mt-2 border-t border-slate-100 pt-2">
              <button
                type="button"
                onClick={() => {
                  onOpenSettings();
                  onNavigate?.();
                }}
                className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50"
              >
                <Settings className="h-4 w-4" />
                Ajustes
              </button>
            </div>
          </>
        ) : null}
      </div>
    </aside>
  );
}

function ShiftChip() {
  const { shift, loading, missing } = usePosShift();
  if (loading || missing) return null;

  return (
    <Link
      href="/pos/turnos"
      className="hidden items-center gap-1.5 rounded-full border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 md:flex"
      title="Turnos y arqueo de caja"
    >
      <span
        className={`h-1.5 w-1.5 rounded-full ${
          shift ? "bg-emerald-500" : "bg-slate-300"
        }`}
      />
      {shift
        ? shift.register?.name ??
          `Caja #${String(shift.number).padStart(2, "0")}`
        : "Caja cerrada"}
    </Link>
  );
}

function ShiftCard({ onNavigate }: { onNavigate?: () => void }) {
  const { shift, loading, missing } = usePosShift();
  if (missing) return null;

  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={`h-2 w-2 shrink-0 rounded-full ${
              shift ? "bg-emerald-500" : "bg-slate-300"
            }`}
          />
          <div className="min-w-0">
            <p className="truncate text-[11px] font-bold text-slate-700">
              {loading
                ? "Cargando caja…"
                : shift
                  ? shift.register?.name ??
                    `Caja #${String(shift.number).padStart(2, "0")}`
                  : "Caja cerrada"}
            </p>
            <p
              className={`truncate text-[10px] ${
                shift ? "text-emerald-700" : "text-slate-400"
              }`}
            >
              {loading
                ? ""
                : shift
                  ? `Abierta ${shiftTime(shift.opened_at)}`
                  : "Sin turno activo"}
            </p>
          </div>
        </div>
        <Link
          href="/pos/turnos"
          onClick={onNavigate}
          className="shrink-0 rounded-md border border-slate-200 bg-white px-2 py-1 text-[10px] font-bold text-slate-600 hover:text-[#3f3fd8]"
        >
          {shift ? "Cierre" : "Abrir"}
        </Link>
      </div>
    </div>
  );
}

function shiftTime(value: string): string {
  return new Intl.DateTimeFormat("es-VE", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "America/Caracas",
  }).format(new Date(value));
}

function RateChip({
  open,
  onOpenChange,
  onOpenSettings,
  canEdit,
}: {
  open: boolean;
  onOpenChange: (value: boolean) => void;
  onOpenSettings: () => void;
  canEdit: boolean;
}) {
  const { rate, source, updatedAt, loading, fetchBcv } = usePosRate();
  const [usd, setUsd] = useState("");
  const [bs, setBs] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setUsd("");
      setBs("");
      setError(null);
    }
  }, [open]);

  function changeUsd(value: string) {
    setUsd(value);
    const amount = toNumber(value);
    setBs(amount > 0 && rate > 0 ? String(round2(amount * rate)) : "");
  }

  function changeBs(value: string) {
    setBs(value);
    const amount = toNumber(value);
    setUsd(amount > 0 && rate > 0 ? String(round2(amount / rate)) : "");
  }

  async function update() {
    setBusy(true);
    setError(null);
    const message = await fetchBcv();
    setBusy(false);
    if (message) setError(message);
  }

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => onOpenChange(!open)}
        className="flex items-center gap-2 rounded-full border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50"
      >
        <DollarSign className="h-3.5 w-3.5 text-slate-400" />
        {loading ? "…" : rate > 0 ? formatBs(rate) : "Sin tasa"}
        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[9px] uppercase text-slate-400">
          {source === "bcv" ? "BCV" : source === "manual" ? "Manual" : "—"}
        </span>
      </button>

      {open ? (
        <div className="absolute right-0 top-11 z-50 w-80 rounded-xl border border-slate-200 bg-white p-4 shadow-xl">
          <div className="flex items-center justify-between">
            <p className="text-sm font-bold text-slate-800">Calculadora</p>
            <span className="text-[10px] font-medium text-slate-400">
              {source === "bcv" ? "BCV" : source === "manual" ? "Manual" : "Sin fuente"}{" "}
              · {relativeTime(updatedAt)}
            </span>
          </div>

          <label className="mt-3 flex flex-col gap-1">
            <span className="text-[11px] font-semibold text-slate-500">
              Dólares
            </span>
            <div className="flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2">
              <span className="text-sm text-slate-400">$</span>
              <input
                value={usd}
                onChange={(event) => changeUsd(event.target.value)}
                inputMode="decimal"
                placeholder="0,00"
                className="w-full bg-transparent text-right text-sm outline-none"
              />
            </div>
          </label>

          <div className="my-2 flex items-center gap-2">
            <div className="h-px flex-1 bg-slate-100" />
            <span className="rounded-full border border-slate-200 px-2 py-0.5 text-[10px] font-semibold text-slate-500">
              ⇅ {rate > 0 ? formatBs(rate) : "Sin tasa"} por $
            </span>
            <div className="h-px flex-1 bg-slate-100" />
          </div>

          <label className="flex flex-col gap-1">
            <span className="text-[11px] font-semibold text-slate-500">
              Bolívares
            </span>
            <div className="flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2">
              <span className="text-sm text-slate-400">Bs</span>
              <input
                value={bs}
                onChange={(event) => changeBs(event.target.value)}
                inputMode="decimal"
                placeholder="0,00"
                className="w-full bg-transparent text-right text-sm outline-none"
              />
            </div>
          </label>

          <div className="mt-3 flex flex-wrap gap-1.5">
            {[1, 5, 10, 20].map((amount) => (
              <button
                key={amount}
                type="button"
                onClick={() => changeUsd(String(amount))}
                className="rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-50"
              >
                ${amount}
              </button>
            ))}
          </div>

          {error ? (
            <p className="mt-2 text-[11px] text-red-600">{error}</p>
          ) : null}

          {canEdit ? (
            <div className="mt-3 flex items-center justify-between border-t border-slate-100 pt-3">
              <button
                type="button"
                onClick={() => void update()}
                disabled={busy}
                className="inline-flex items-center gap-1.5 text-[11px] font-bold text-[#3f3fd8] hover:underline disabled:opacity-60"
              >
                {busy ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <RefreshCw className="h-3 w-3" />
                )}
                Actualizar BCV
              </button>
              <button
                type="button"
                onClick={onOpenSettings}
                className="text-[11px] font-semibold text-slate-500 hover:text-[#3f3fd8]"
              >
                Cambiar tasa en Ajustes →
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function relativeTime(value: string | null): string {
  if (!value) return "sin actualizar";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "sin actualizar";
  const minutes = Math.floor((Date.now() - date.getTime()) / 60000);
  if (minutes < 1) return "hace un momento";
  if (minutes < 60) return `hace ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `hace ${hours} h`;
  return new Intl.DateTimeFormat("es-VE", {
    day: "2-digit",
    month: "short",
  }).format(date);
}

/** Cabecera de página reutilizable por las pantallas del POS. */
export function PosPageHeader({
  title,
  subtitle,
  actions,
}: {
  title: string;
  subtitle?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
      <div>
        <h1 className="text-xl font-black tracking-tight text-slate-900">
          {title}
        </h1>
        {subtitle ? (
          <p className="mt-0.5 text-sm text-slate-500">{subtitle}</p>
        ) : null}
      </div>
      {actions ? <div className="flex items-center gap-2">{actions}</div> : null}
    </div>
  );
}

/** Tarjeta de métrica con equivalente en bolívares. */
export function PosMetric({
  label,
  value,
  rate,
  hint,
  highlight,
}: {
  label: string;
  value: number;
  rate: number;
  hint?: string;
  highlight?: boolean;
}) {
  return (
    <div
      className={`rounded-xl border p-4 ${
        highlight
          ? "border-indigo-200 bg-indigo-50/60"
          : "border-slate-200 bg-white"
      }`}
    >
      <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
        {label}
      </p>
      <p className="mt-1 text-2xl font-black tracking-tight text-slate-900">
        {formatUsd(value)}
      </p>
      <p className="text-[11px] text-slate-500">{formatBs(value * rate)}</p>
      {hint ? <p className="mt-1 text-[11px] text-slate-400">{hint}</p> : null}
    </div>
  );
}

/** Botón primario del POS. */
export function PosButton({
  children,
  onClick,
  type = "button",
  disabled,
  variant = "primary",
  className = "",
}: {
  children: ReactNode;
  onClick?: () => void;
  type?: "button" | "submit";
  disabled?: boolean;
  variant?: "primary" | "outline" | "ghost";
  className?: string;
}) {
  const base =
    "inline-flex items-center justify-center gap-2 rounded-xl px-3.5 py-2 text-sm font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-60";
  const styles =
    variant === "primary"
      ? "bg-[#3f3fd8] text-white hover:bg-[#3535c4]"
      : variant === "outline"
        ? "border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
        : "text-slate-600 hover:bg-slate-100";

  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      className={`${base} ${styles} ${className}`}
    >
      {children}
    </button>
  );
}

export { ACCENT };
