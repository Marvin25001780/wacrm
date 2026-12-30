"use client";

import { useCallback, useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { AuthProvider, useAuth } from "@/hooks/use-auth";
import { Sidebar } from "@/components/layout/sidebar";
import { Header } from "@/components/layout/header";
import { OnboardingWizard, isOnboardingPending } from "@/components/onboarding/onboarding-wizard";
import { PresenceHeartbeat } from "@/components/presence/presence-heartbeat";
import { SessionSecurityGuard } from "@/components/auth/session-security-guard";
import { OpenReplayTracker } from "@/components/integrations/openreplay-tracker";
import { TelephonyProvider } from "@/components/telephony/telephony-provider";
import { Softphone } from "@/components/telephony/softphone";
import { minRoleForPath } from "@/lib/nav";
import { hasMinRole, type AccountRole } from "@/lib/auth/roles";
import {
  MODULE_CATALOG,
  isModuleEnabled,
  moduleKeyForPath,
} from "@/lib/modules";

/**
 * Primera ruta permitida por módulos Y por rol. Evita el bucle entre
 * el guardia de módulos y el de roles (p. ej. un agente con solo
 * "Analítica" habilitada, que es admin-only).
 */
function safeFallback(
  enabled: readonly string[],
  role: AccountRole | null,
): string {
  for (const entry of MODULE_CATALOG) {
    if (!isModuleEnabled(enabled, entry.key)) continue;
    const href = entry.hrefs[0];
    const required = minRoleForPath(href);
    if (!required) return href;
    if (role === "viewer") return href;
    if (role && hasMinRole(role, required)) return href;
  }
  return "/settings";
}

// Auth-gated dashboard shell. Extracted from the layout so the layout
// itself can stay a server component and export metadata (noindex) —
// client components can't export Next's metadata object.

function DashboardShellInner({ children }: { children: React.ReactNode }) {
  const {
    user,
    loading,
    accountRole,
    account,
    profile,
    canEditSettings,
    enabledModules,
  } = useAuth();
  const router = useRouter();
  const pathname = usePathname();

  // Sidebar drawer state — only used on mobile. On lg+ the sidebar is
  // always visible and this stays at `false` (ignored by the component).
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const closeSidebar = useCallback(() => setSidebarOpen(false), []);

  useEffect(() => {
    if (!loading && !user) {
      router.push("/login");
      return;
    }

    // Drostig: el rol `seller` solo existe para el POS/marketplace.
    // Nunca entra al CRM (ni bandeja, ni contactos, ni settings).
    if (!loading && user && accountRole === "seller") {
      if (!pathname || !pathname.startsWith("/pos")) {
        router.replace("/pos/vender");
      }
      return;
    }

    // Role-based route guard: agents cannot access admin-only sections.
    // Viewers browse everywhere in read-only mode; individual pages gate
    // their own write actions. Settings sub-sections are handled inside
    // /settings.
    if (!loading && user && accountRole && pathname && accountRole !== "viewer") {
      const requiredRole = minRoleForPath(pathname);
      if (requiredRole && !hasMinRole(accountRole, requiredRole)) {
        router.replace("/inbox");
        return;
      }
    }

    // Guardia por módulos: si el negocio no tiene habilitada la
    // sección, redirige a la primera disponible.
    if (!loading && user && account && pathname) {
      const key = moduleKeyForPath(pathname);
      if (key && !isModuleEnabled(enabledModules, key)) {
        router.replace(safeFallback(enabledModules, accountRole));
      }
    }
  }, [user, loading, accountRole, account, pathname, router, enabledModules]);

  if (loading) {
    return (
      <div className="flex h-screen items-center justify-center bg-background">
        <div className="flex flex-col items-center gap-4">
          <div className="flex size-12 items-center justify-center rounded-2xl bg-primary/10 ring-1 ring-primary/20">
            <div className="size-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          </div>
          <p className="text-sm text-muted-foreground">Cargando tu espacio…</p>
        </div>
      </div>
    );
  }

  if (!user) return null;

  // El vendedor de Drostig no ve la shell del CRM: se le redirige al
  // POS (`/pos/vender`) y, mientras ocurre, solo mostramos un spinner.
  if (accountRole === "seller") {
    return (
      <div className="flex h-screen items-center justify-center bg-background">
        <div className="flex flex-col items-center gap-4">
          <div className="flex size-12 items-center justify-center rounded-2xl bg-primary/10 ring-1 ring-primary/20">
            <div className="size-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          </div>
          <p className="text-sm text-muted-foreground">Abriendo el POS…</p>
        </div>
      </div>
    );
  }

  // Wizard de bienvenida: LARGO mientras el perfil no tenga sello
  // (068) y, si ya lo tiene, CORTO para el negocio sin sellar (069).
  // En el corto solo entra un admin+: es el que puede responder por la
  // cuenta (un agente/visor recibirá 403 al guardar). Completar y
  // saltar sellan, así que cada uno aparece una única vez.
  const onboardingPending =
    !!profile && isOnboardingPending(profile.onboarding_completed_at);
  const shortPending =
    !onboardingPending &&
    !!account &&
    isOnboardingPending(account.onboarding_completed_at) &&
    canEditSettings === true;

  return (
    <TelephonyProvider>
      <div className="relative flex h-screen overflow-hidden bg-background">
        {/* Luz ambiental: dos focos apenas visibles del color de
            acento. Da profundidad al fondo y separa la barra lateral
            del contenido sin tocar el contraste del texto. */}
        <div
          aria-hidden="true"
          className="ambient-glow pointer-events-none absolute inset-0"
        />
        {/* Wizard de bienvenida (068 largo / 069 corto) mientras el
            sello correspondiente esté en NULL. Se pinta sobre la pantalla
            en la que estés — igual que Kommo. El `key` obliga a una
            instancia nueva cuando cambia de modo: el salto del largo
            sella al usuario y, al instante, entra el corto del negocio —
            sin reiniciar, el componente heredaría el paso actual y
            quedaría fuera de su propia secuencia. */}
        {onboardingPending || shortPending ? (
          <OnboardingWizard key={onboardingPending ? "long" : "short"} />
        ) : null}
        {/* Reports this tab's online/away presence once we know a user is
            signed in. Headless — renders nothing. */}
        <PresenceHeartbeat />
        {/* Sesión única por usuario, latido y cierre por inactividad (60 min). */}
        <SessionSecurityGuard />
        {/* Grabación de sesiones (opcional por negocio). Headless. */}
        <OpenReplayTracker
          userID={user.id}
          accountName={account?.name}
          role={accountRole}
        />
        <Sidebar open={sidebarOpen} onClose={closeSidebar} />
        <div className="relative flex flex-1 flex-col overflow-hidden">
          <Header onOpenSidebar={() => setSidebarOpen(true)} />
          {/* Thinner horizontal padding on mobile so cards have room to breathe. */}
          <main className="flex-1 overflow-y-auto p-4 sm:p-6">{children}</main>
        </div>
        {accountRole !== "viewer" &&
        isModuleEnabled(enabledModules, "telephony") ? (
          <Softphone />
        ) : null}
      </div>
    </TelephonyProvider>
  );
}

export function DashboardShell({ children }: { children: React.ReactNode }) {
  return (
    <AuthProvider>
      <DashboardShellInner>{children}</DashboardShellInner>
    </AuthProvider>
  );
}
