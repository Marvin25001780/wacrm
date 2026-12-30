"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  BadgeCheck,
  Bike,
  CheckCircle2,
  Clock,
  ExternalLink,
  FileText,
  KeyRound,
  Loader2,
  LogIn,
  MapPin,
  Package,
  Phone,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Store,
  X,
  XCircle,
} from "lucide-react";

import {
  KYC_STATUS_LABELS,
  RESERVATION_STATUS_LABELS,
  RESOLUTION_LABELS,
  isReservationOverdue,
  shortSubOrderId,
  type KycDecision,
  type ReservationResolution,
} from "@/lib/drostig/admin";

interface KycDoc {
  id: string;
  store_id: string;
  kind: string;
  storage_path: string;
  status: string;
  reviewed_at: string | null;
  created_at: string;
}

interface StoreRow {
  id: string;
  account_id: string;
  display_name: string;
  legal_name: string | null;
  rif: string | null;
  representative_name: string | null;
  representative_document: string | null;
  private_phone: string | null;
  pickup_address: string | null;
  pickup_zone: string | null;
  kyc_status: string;
  kyc_reviewed_at: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  account_name: string | null;
  account_slug: string | null;
  documents: KycDoc[];
}

interface ListingRow {
  id: string;
  account_id: string;
  store_id: string;
  pos_product_id: string;
  sku: string | null;
  name: string;
  synonyms: string | null;
  shelf_location: string | null;
  is_electrical: boolean;
  base_price_usd: number | string;
  public_price_usd: number | string;
  is_active: boolean;
  is_published_store: boolean;
  is_published_admin: boolean;
  published_at: string | null;
  updated_at: string;
  account_name: string | null;
  store_name: string | null;
  stock: number;
  reserved_stock: number;
  available_stock: number;
  product_active: boolean;
}

interface ReservationRow {
  id: string;
  account_id: string;
  store_id: string;
  listing_id: string;
  pos_product_id: string;
  sub_order_id: string;
  quantity: number | string;
  base_unit_price_usd: number | string;
  base_total_usd: number | string;
  status: string;
  pin_1_configured: boolean;
  pin_1_used_at: string | null;
  requested_at: string;
  sla_deadline: string;
  responded_at: string | null;
  reserved_at: string | null;
  dispatched_at: string | null;
  cancelled_at: string | null;
  resolution: string | null;
  admin_alerted_at: string | null;
  notes: string | null;
  account_name: string | null;
  store_name: string | null;
  listing_name: string | null;
  listing_sku: string | null;
}

interface Summary {
  stores: number;
  stores_pending_kyc: number;
  listings: number;
  listings_pending_admin: number;
  listings_published: number;
  reservations: number;
  reservations_pending: number;
  reservations_overdue: number;
  reservations_overdue_unalerted: number;
}

interface Overview {
  admin_email: string;
  generated_at: string;
  stores: StoreRow[];
  listings: ListingRow[];
  reservations: ReservationRow[];
  summary: Summary;
}

type Tab = "publicacion" | "tiendas" | "reservas";
type PublishDecision = { listing: ListingRow; publish: boolean };
type KycConfirm = { store: StoreRow; status: KycDecision };
type CancelTarget = ReservationRow;

const DOC_KIND_LABELS: Record<string, string> = {
  rif: "RIF",
  representative_id: "Cédula del representante",
  storefront_photo: "Foto de fachada",
  counter_photo: "Foto de mostrador",
  other: "Otro documento",
};

function formatUsd(value: number | string): string {
  const amount = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(amount)) return "—";
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount);
}

function formatDateTime(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("es-VE", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: "America/Caracas",
  }).format(date);
}

function slaText(reservation: ReservationRow, now: number): string {
  const deadline = Date.parse(reservation.sla_deadline);
  if (!Number.isFinite(deadline)) return "—";
  const diffMs = deadline - now;
  const minutes = Math.max(1, Math.ceil(Math.abs(diffMs) / 60000));
  if (reservation.status !== "PENDING") {
    return `SLA respondido ${formatDateTime(reservation.sla_deadline)}`;
  }
  if (diffMs < 0) return `SLA vencido hace ${minutes} min`;
  return `SLA vence en ${minutes} min`;
}

async function readError(response: Response): Promise<string> {
  const body = (await response.json().catch(() => null)) as {
    error?: string;
  } | null;
  return body?.error ?? `Error ${response.status}`;
}

export function DrostigAdminPanel() {
  const [data, setData] = useState<Overview | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [authStatus, setAuthStatus] = useState<401 | 403 | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("publicacion");
  const [listingFilter, setListingFilter] = useState<
    "pendientes" | "publicados" | "todos"
  >("pendientes");
  const [now, setNow] = useState(() => Date.now());

  const [publishDecision, setPublishDecision] =
    useState<PublishDecision | null>(null);
  const [kycConfirm, setKycConfirm] = useState<KycConfirm | null>(null);
  const [cancelTarget, setCancelTarget] = useState<CancelTarget | null>(null);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30000);
    return () => window.clearInterval(timer);
  }, []);

  const load = useCallback(async (initial = false) => {
    if (initial) setLoading(true);
    else setRefreshing(true);
    try {
      const response = await fetch("/api/drostig/admin/overview", {
        cache: "no-store",
      });
      if (response.status === 401 || response.status === 403) {
        setAuthStatus(response.status);
        setLoadError(await readError(response));
        setData(null);
        return;
      }
      if (!response.ok) {
        setLoadError(await readError(response));
        return;
      }
      const payload = (await response.json()) as Overview;
      setAuthStatus(null);
      setLoadError(null);
      setData(payload);
      setNow(Date.now());
    } catch {
      setLoadError("No se pudo conectar con el servidor.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- carga inicial del panel Admin
    void load(true);
  }, [load]);

  async function runAction(
    key: string,
    url: string,
    body?: unknown,
    successMessage?: string,
  ): Promise<boolean> {
    if (busy) return false;
    setBusy(key);
    setActionError(null);
    setNotice(null);
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body ?? {}),
      });
      if (!response.ok) {
        setActionError(await readError(response));
        return false;
      }
      if (successMessage) setNotice(successMessage);
      await load();
      return true;
    } catch {
      setActionError("No se pudo conectar con el servidor.");
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function confirmPublish(note: string) {
    if (!publishDecision) return;
    const { listing, publish } = publishDecision;
    const ok = await runAction(
      `publish:${listing.id}`,
      `/api/drostig/admin/listings/${listing.id}/publish`,
      { publish, note },
      publish
        ? `"${listing.name}" aprobada por Admin.`
        : `"${listing.name}" quedó sin aprobación de Admin.`,
    );
    if (ok) setPublishDecision(null);
  }

  async function confirmKyc() {
    if (!kycConfirm) return;
    const { store, status } = kycConfirm;
    const ok = await runAction(
      `kyc:${store.id}`,
      `/api/drostig/admin/stores/${store.id}/kyc`,
      { status },
      status === "verified"
        ? `KYC de ${store.display_name} verificado.`
        : `KYC de ${store.display_name} rechazado.`,
    );
    if (ok) setKycConfirm(null);
  }

  async function confirmCancel(resolution: ReservationResolution, note: string) {
    if (!cancelTarget) return;
    const target = cancelTarget;
    const ok = await runAction(
      `cancel:${target.id}`,
      `/api/drostig/admin/reservations/${target.id}/cancel`,
      { resolution, note },
      `Reserva ${shortSubOrderId(target.sub_order_id)} cancelada (${RESOLUTION_LABELS[resolution]}).`,
    );
    if (ok) setCancelTarget(null);
  }

  async function flagOverdue() {
    if (busy) return;
    setBusy("flag-overdue");
    setActionError(null);
    setNotice(null);
    try {
      const response = await fetch(
        "/api/drostig/admin/reservations/flag-overdue",
        { method: "POST" },
      );
      if (!response.ok) {
        setActionError(await readError(response));
        return;
      }
      const payload = (await response.json()) as {
        result?: { flagged?: number };
      };
      const flagged = Number(payload.result?.flagged ?? 0);
      setNotice(
        flagged > 0
          ? `Se alertaron ${flagged} ${flagged === 1 ? "reserva vencida" : "reservas vencidas"}.`
          : "No había reservas vencidas nuevas por alertar.",
      );
      await load();
    } catch {
      setActionError("No se pudo conectar con el servidor.");
    } finally {
      setBusy(null);
    }
  }

  const filteredListings = useMemo(() => {
    const list = data?.listings ?? [];
    if (listingFilter === "pendientes") {
      return list.filter(
        (l) => l.is_active && l.is_published_store && !l.is_published_admin,
      );
    }
    if (listingFilter === "publicados") {
      return list.filter((l) => l.is_published_admin);
    }
    return list;
  }, [data, listingFilter]);

  const reservations = data?.reservations ?? [];

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f4f0e8] text-[#15191b]">
        <div className="flex flex-col items-center gap-3">
          <Loader2 className="h-6 w-6 animate-spin text-[#e2552b]" />
          <p className="text-sm font-semibold text-[#15191b]/60">
            Cargando panel de Admin…
          </p>
        </div>
      </div>
    );
  }

  if (authStatus) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f4f0e8] px-4 text-[#15191b]">
        <div className="w-full max-w-md rounded-3xl border border-[#15191b]/10 bg-white p-6 shadow-[0_24px_60px_-36px_rgba(0,0,0,0.3)]">
          <span className="grid h-12 w-12 place-items-center rounded-2xl bg-[#e2552b]/10 text-[#c43d16]">
            {authStatus === 401 ? (
              <LogIn className="h-6 w-6" aria-hidden="true" />
            ) : (
              <ShieldAlert className="h-6 w-6" aria-hidden="true" />
            )}
          </span>
          <h1 className="mt-4 text-2xl font-black tracking-tight">
            {authStatus === 401 ? "Inicie sesión" : "Acceso restringido"}
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-[#15191b]/65">
            {loadError ??
              "Este panel es solo para administradores de plataforma de Drostig."}
          </p>
          {authStatus === 401 ? (
            <a
              href="/login"
              className="mt-5 inline-flex items-center gap-2 rounded-xl bg-[#15191b] px-4 py-2.5 text-sm font-bold text-[#f4f0e8] hover:bg-[#2a3033] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#e2552b]"
            >
              <LogIn className="h-4 w-4" aria-hidden="true" />
              Ir a iniciar sesión
            </a>
          ) : (
            <p className="mt-4 rounded-xl border border-[#15191b]/10 bg-[#f4f0e8] px-3 py-2 text-xs text-[#15191b]/60">
              El acceso se autoriza con la variable{" "}
              <code className="font-mono">DROSTIG_ADMIN_EMAILS</code>. Si su
              correo debería tener acceso, pida que lo agreguen ahí.
            </p>
          )}
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f4f0e8] px-4 text-[#15191b]">
        <div className="w-full max-w-md rounded-3xl border border-[#15191b]/10 bg-white p-6">
          <AlertTriangle className="h-6 w-6 text-[#c43d16]" aria-hidden="true" />
          <h1 className="mt-3 text-xl font-black">No se pudo cargar el panel</h1>
          <p className="mt-2 text-sm text-[#15191b]/65">
            {loadError ?? "Error inesperado."}
          </p>
          <button
            type="button"
            onClick={() => void load(true)}
            className="mt-4 rounded-xl bg-[#15191b] px-4 py-2.5 text-sm font-bold text-[#f4f0e8] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#e2552b]"
          >
            Reintentar
          </button>
        </div>
      </div>
    );
  }

  const summary = data.summary;

  return (
    <div className="min-h-screen overflow-x-clip bg-[#f4f0e8] text-[#15191b]">
      <header className="border-b border-white/10 bg-[#15191b] text-[#f4f0e8]">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-6">
          <div className="flex items-center gap-3">
            <span className="grid h-9 w-9 place-items-center rounded-lg bg-[#e2552b] text-lg font-black text-[#15191b]">
              D
            </span>
            <div>
              <p className="text-base font-black leading-tight tracking-tight">
                Drostig · Panel Admin
              </p>
              <p className="text-xs text-[#f4f0e8]/60">{data.admin_email}</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <a
              href="https://drostig.nexusbpo.space"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 px-3 py-2 text-xs font-semibold text-[#f4f0e8]/85 hover:bg-white/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#e2552b]"
            >
              Catálogo público
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
            <button
              type="button"
              onClick={() => void load()}
              disabled={refreshing}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#e2552b] px-3 py-2 text-xs font-bold text-[#15191b] hover:bg-[#ef6a43] disabled:opacity-60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#f4f0e8]"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`}
                aria-hidden="true"
              />
              Actualizar
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6 sm:py-8">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-2xl font-black tracking-tight sm:text-3xl">
              Control maestro del marketplace
            </h1>
            <p className="mt-1 text-sm text-[#15191b]/60">
              Doble llave de publicación, verificación KYC y reservas con SLA de
              15 minutos. Datos actualizados al{" "}
              {formatDateTime(data.generated_at)}.
            </p>
          </div>
        </div>

        <section
          aria-label="Resumen"
          className="mt-5 grid grid-cols-2 gap-3 lg:grid-cols-4"
        >
          <SummaryCard
            icon={<Store className="h-4 w-4" aria-hidden="true" />}
            label="Tiendas"
            value={summary.stores}
            hint={`${summary.stores_pending_kyc} con KYC pendiente`}
          />
          <SummaryCard
            icon={<KeyRound className="h-4 w-4" aria-hidden="true" />}
            label="Pendientes de Admin"
            value={summary.listings_pending_admin}
            hint={`${summary.listings_published} publicados en el catálogo`}
            alert={summary.listings_pending_admin > 0}
          />
          <SummaryCard
            icon={<Clock className="h-4 w-4" aria-hidden="true" />}
            label="Reservas por confirmar"
            value={summary.reservations_pending}
            hint={`${summary.reservations} reservas en total`}
          />
          <SummaryCard
            icon={<AlertTriangle className="h-4 w-4" aria-hidden="true" />}
            label="SLA vencido"
            value={summary.reservations_overdue}
            hint={`${summary.reservations_overdue_unalerted} sin alertar`}
            alert={summary.reservations_overdue > 0}
          />
        </section>

        {actionError ? (
          <div
            role="alert"
            className="mt-4 flex items-start justify-between gap-3 rounded-2xl border border-[#b42318]/25 bg-[#fef3f2] px-4 py-3 text-sm text-[#912018]"
          >
            <span className="flex items-start gap-2">
              <AlertTriangle
                className="mt-0.5 h-4 w-4 shrink-0"
                aria-hidden="true"
              />
              {actionError}
            </span>
            <button
              type="button"
              onClick={() => setActionError(null)}
              aria-label="Cerrar error"
              className="rounded-lg p-1 hover:bg-[#912018]/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#e2552b]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        ) : null}
        {notice ? (
          <div
            role="status"
            className="mt-4 flex items-start justify-between gap-3 rounded-2xl border border-[#1f7a4d]/25 bg-[#eaf7f0] px-4 py-3 text-sm text-[#155f3a]"
          >
            <span className="flex items-start gap-2">
              <CheckCircle2
                className="mt-0.5 h-4 w-4 shrink-0"
                aria-hidden="true"
              />
              {notice}
            </span>
            <button
              type="button"
              onClick={() => setNotice(null)}
              aria-label="Cerrar aviso"
              className="rounded-lg p-1 hover:bg-[#155f3a]/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#e2552b]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        ) : null}
        {loadError ? (
          <div
            role="alert"
            className="mt-4 rounded-2xl border border-[#b42318]/25 bg-[#fef3f2] px-4 py-3 text-sm text-[#912018]"
          >
            {loadError}
          </div>
        ) : null}

        <div
          role="tablist"
          aria-label="Secciones del panel Admin"
          className="mt-6 flex flex-wrap gap-2"
        >
          <TabButton
            active={tab === "publicacion"}
            onClick={() => setTab("publicacion")}
            label="Publicación"
            count={summary.listings_pending_admin}
          />
          <TabButton
            active={tab === "tiendas"}
            onClick={() => setTab("tiendas")}
            label="Tiendas y KYC"
            count={summary.stores}
          />
          <TabButton
            active={tab === "reservas"}
            onClick={() => setTab("reservas")}
            label="Reservas"
            count={summary.reservations}
          />
        </div>

        {tab === "publicacion" ? (
          <section className="mt-5" aria-label="Publicación de listings">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap gap-1.5 rounded-xl border border-[#15191b]/10 bg-white p-1">
                {(
                  [
                    ["pendientes", "Pendientes de Admin"],
                    ["publicados", "Aprobados"],
                    ["todos", "Todos"],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setListingFilter(key)}
                    aria-pressed={listingFilter === key}
                    className={`rounded-lg px-3 py-1.5 text-xs font-bold focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#e2552b] ${
                      listingFilter === key
                        ? "bg-[#15191b] text-[#f4f0e8]"
                        : "text-[#15191b]/65 hover:bg-[#15191b]/5"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <p className="text-xs text-[#15191b]/55">
                La tienda controla su llave; Admin solo aprueba o retira la
                segunda llave.
              </p>
            </div>

            {filteredListings.length === 0 ? (
              <EmptyState
                icon={<Package className="h-5 w-5" aria-hidden="true" />}
                title={
                  listingFilter === "pendientes"
                    ? "No hay repuestos esperando aprobación."
                    : "No hay repuestos en esta vista."
                }
                text={
                  listingFilter === "pendientes"
                    ? "Cuando una tienda publique un repuesto del catálogo aparecerá aquí para su revisión."
                    : "Cambie el filtro para ver otros listings."
                }
              />
            ) : (
              <ul className="mt-4 space-y-3">
                {filteredListings.map((listing) => {
                  const visible =
                    listing.is_active &&
                    listing.is_published_store &&
                    listing.is_published_admin &&
                    listing.product_active &&
                    listing.available_stock > 0;
                  return (
                    <li
                      key={listing.id}
                      className="rounded-2xl border border-[#15191b]/10 bg-white p-4 sm:p-5"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="text-base font-extrabold tracking-tight [overflow-wrap:break-word]">
                              {listing.name}
                            </h3>
                            {listing.is_electrical ? (
                              <span className="rounded-full border border-[#e2552b]/30 bg-[#e2552b]/10 px-2 py-0.5 text-[10px] font-bold text-[#b53a15]">
                                Eléctrica
                              </span>
                            ) : null}
                          </div>
                          <p className="mt-1 text-xs text-[#15191b]/55">
                            {listing.store_name ?? "Tienda sin nombre"}
                            {listing.account_name
                              ? ` · ${listing.account_name}`
                              : ""}
                            {listing.sku ? ` · SKU ${listing.sku}` : ""}
                          </p>
                          <div className="mt-3 flex flex-wrap gap-1.5 text-[11px] font-bold">
                            <StateChip
                              ok={listing.is_active && listing.product_active}
                              okText="Activo"
                              offText="Inactivo"
                            />
                            <StateChip
                              ok={listing.is_published_store}
                              okText="Tienda: publicada"
                              offText="Tienda: oculta"
                            />
                            <StateChip
                              ok={listing.is_published_admin}
                              okText="Admin: aprobada"
                              offText="Admin: pendiente"
                            />
                            <span
                              className={`rounded-full px-2.5 py-1 ${
                                visible
                                  ? "bg-[#1f7a4d]/10 text-[#155f3a]"
                                  : "bg-[#15191b]/5 text-[#15191b]/55"
                              }`}
                            >
                              {visible
                                ? "Visible en catálogo público"
                                : "No visible al público"}
                            </span>
                          </div>
                          <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-4">
                            <div>
                              <dt className="text-[#15191b]/50">
                                Precio base tienda
                              </dt>
                              <dd className="font-bold">
                                {formatUsd(listing.base_price_usd)}
                              </dd>
                            </div>
                            <div>
                              <dt className="text-[#15191b]/50">
                                Precio cliente (+4%)
                              </dt>
                              <dd className="font-bold text-[#155f3a]">
                                {formatUsd(listing.public_price_usd)}
                              </dd>
                            </div>
                            <div>
                              <dt className="text-[#15191b]/50">
                                Disponible
                              </dt>
                              <dd className="font-bold">
                                {listing.available_stock}
                                <span className="font-normal text-[#15191b]/45">
                                  {" "}
                                  ({listing.stock} físico −{" "}
                                  {listing.reserved_stock} reservado)
                                </span>
                              </dd>
                            </div>
                            <div>
                              <dt className="text-[#15191b]/50">
                                Aprobación Admin
                              </dt>
                              <dd className="font-bold">
                                {listing.is_published_admin
                                  ? formatDateTime(listing.published_at)
                                  : "—"}
                              </dd>
                            </div>
                          </dl>
                        </div>

                        <div className="flex shrink-0 flex-col gap-2">
                          {listing.is_published_admin ? (
                            <button
                              type="button"
                              onClick={() =>
                                setPublishDecision({
                                  listing,
                                  publish: false,
                                })
                              }
                              disabled={Boolean(busy)}
                              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[#b42318]/30 bg-white px-3.5 py-2 text-xs font-bold text-[#912018] hover:bg-[#fef3f2] disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#e2552b]"
                            >
                              <XCircle
                                className="h-3.5 w-3.5"
                                aria-hidden="true"
                              />
                              Retirar aprobación
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() =>
                                setPublishDecision({
                                  listing,
                                  publish: true,
                                })
                              }
                              disabled={
                                Boolean(busy) ||
                                !listing.is_active ||
                                !listing.is_published_store
                              }
                              title={
                                !listing.is_published_store
                                  ? "La tienda debe publicarlo primero"
                                  : undefined
                              }
                              className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#1f7a4d] px-3.5 py-2 text-xs font-bold text-white hover:bg-[#17603c] disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#e2552b]"
                            >
                              <BadgeCheck
                                className="h-3.5 w-3.5"
                                aria-hidden="true"
                              />
                              Aprobar publicación
                            </button>
                          )}
                          {!listing.is_published_store ? (
                            <span className="max-w-[150px] text-[10px] leading-snug text-[#15191b]/50">
                              La tienda aún no lo publica.
                            </span>
                          ) : null}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        ) : null}

        {tab === "tiendas" ? (
          <section className="mt-5" aria-label="Tiendas y KYC">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-[#15191b]/60">
                El teléfono privado, RIF y documentos son visibles solo para
                Admin/Nexus; nunca se exponen al público.
              </p>
            </div>

            {data.stores.length === 0 ? (
              <EmptyState
                icon={<Store className="h-5 w-5" aria-hidden="true" />}
                title="Aún no hay tiendas registradas."
                text="Una tienda aparece cuando importa su catálogo o configura su tienda en el marketplace."
              />
            ) : (
              <ul className="mt-4 space-y-3">
                {data.stores.map((store) => {
                  const kycLabel =
                    KYC_STATUS_LABELS[store.kyc_status] ?? store.kyc_status;
                  const kycOk = store.kyc_status === "verified";
                  return (
                    <li
                      key={store.id}
                      className="rounded-2xl border border-[#15191b]/10 bg-white p-4 sm:p-5"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="text-base font-extrabold tracking-tight">
                              {store.display_name}
                            </h3>
                            <span
                              className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${
                                kycOk
                                  ? "bg-[#1f7a4d]/10 text-[#155f3a]"
                                  : store.kyc_status === "rejected"
                                    ? "bg-[#b42318]/10 text-[#912018]"
                                    : "bg-amber-500/15 text-amber-800"
                              }`}
                            >
                              KYC: {kycLabel}
                            </span>
                            <span
                              className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${
                                store.is_active
                                  ? "bg-[#1f7a4d]/10 text-[#155f3a]"
                                  : "bg-[#15191b]/5 text-[#15191b]/55"
                              }`}
                            >
                              {store.is_active ? "Tienda activa" : "Inactiva"}
                            </span>
                          </div>
                          <p className="mt-1 text-xs text-[#15191b]/55">
                            {store.account_name ?? "Negocio sin nombre"}
                            {store.account_slug
                              ? ` · ${store.account_slug}.nexusbpo.space`
                              : ""}
                          </p>

                          <dl className="mt-3 grid gap-x-6 gap-y-2 text-xs sm:grid-cols-2 lg:grid-cols-3">
                            <div>
                              <dt className="text-[#15191b]/50">
                                Razón social
                              </dt>
                              <dd className="font-semibold">
                                {store.legal_name ?? "—"}
                              </dd>
                            </div>
                            <div>
                              <dt className="text-[#15191b]/50">RIF</dt>
                              <dd className="font-semibold">
                                {store.rif ?? "—"}
                              </dd>
                            </div>
                            <div>
                              <dt className="text-[#15191b]/50">
                                Representante
                              </dt>
                              <dd className="font-semibold">
                                {store.representative_name ?? "—"}
                                {store.representative_document
                                  ? ` · C.I. ${store.representative_document}`
                                  : ""}
                              </dd>
                            </div>
                            <div>
                              <dt className="flex items-center gap-1 text-[#15191b]/50">
                                <Phone
                                  className="h-3 w-3"
                                  aria-hidden="true"
                                />
                                Teléfono privado (solo Admin)
                              </dt>
                              <dd className="font-semibold">
                                {store.private_phone ?? "—"}
                              </dd>
                            </div>
                            <div className="sm:col-span-2">
                              <dt className="flex items-center gap-1 text-[#15191b]/50">
                                <MapPin
                                  className="h-3 w-3"
                                  aria-hidden="true"
                                />
                                Retiro
                              </dt>
                              <dd className="font-semibold">
                                {[store.pickup_zone, store.pickup_address]
                                  .filter(Boolean)
                                  .join(" · ") || "—"}
                              </dd>
                            </div>
                          </dl>

                          <div className="mt-3 rounded-xl border border-[#15191b]/10 bg-[#f4f0e8]/70 p-3">
                            <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-[#15191b]/55">
                              <FileText
                                className="h-3.5 w-3.5"
                                aria-hidden="true"
                              />
                              Documentos KYC ({store.documents.length})
                            </p>
                            {store.documents.length === 0 ? (
                              <p className="mt-1 text-xs text-[#15191b]/50">
                                La tienda aún no ha cargado documentos.
                              </p>
                            ) : (
                              <ul className="mt-2 space-y-1 text-xs">
                                {store.documents.map((doc) => (
                                  <li
                                    key={doc.id}
                                    className="flex flex-wrap items-center justify-between gap-2"
                                  >
                                    <span className="min-w-0">
                                      <span className="font-semibold">
                                        {DOC_KIND_LABELS[doc.kind] ?? doc.kind}
                                      </span>
                                      <span className="ml-2 break-all text-[#15191b]/50">
                                        {doc.storage_path}
                                      </span>
                                    </span>
                                    <span
                                      className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                                        doc.status === "approved"
                                          ? "bg-[#1f7a4d]/10 text-[#155f3a]"
                                          : doc.status === "rejected"
                                            ? "bg-[#b42318]/10 text-[#912018]"
                                            : "bg-[#15191b]/5 text-[#15191b]/60"
                                      }`}
                                    >
                                      {doc.status}
                                    </span>
                                  </li>
                                ))}
                              </ul>
                            )}
                          </div>
                        </div>

                        <div className="flex shrink-0 flex-col gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              setKycConfirm({ store, status: "verified" })
                            }
                            disabled={
                              Boolean(busy) || store.kyc_status === "verified"
                            }
                            className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#1f7a4d] px-3.5 py-2 text-xs font-bold text-white hover:bg-[#17603c] disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#e2552b]"
                          >
                            <ShieldCheck
                              className="h-3.5 w-3.5"
                              aria-hidden="true"
                            />
                            Verificar KYC
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setKycConfirm({ store, status: "rejected" })
                            }
                            disabled={
                              Boolean(busy) || store.kyc_status === "rejected"
                            }
                            className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[#b42318]/30 bg-white px-3.5 py-2 text-xs font-bold text-[#912018] hover:bg-[#fef3f2] disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#e2552b]"
                          >
                            <XCircle
                              className="h-3.5 w-3.5"
                              aria-hidden="true"
                            />
                            Rechazar KYC
                          </button>
                          <span className="max-w-[150px] text-[10px] leading-snug text-[#15191b]/50">
                            {store.kyc_reviewed_at
                              ? `Revisado: ${formatDateTime(store.kyc_reviewed_at)}`
                              : "Sin revisión todavía"}
                          </span>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        ) : null}

        {tab === "reservas" ? (
          <section className="mt-5" aria-label="Reservas del marketplace">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-[#15191b]/60">
                Las reservas no guardan datos del cliente, precio final ni
                factura. Un SLA vencido solo alerta: no cancela automáticamente.
              </p>
              <button
                type="button"
                onClick={() => void flagOverdue()}
                disabled={Boolean(busy)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#15191b] px-3.5 py-2 text-xs font-bold text-[#f4f0e8] hover:bg-[#2a3033] disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#e2552b]"
              >
                {busy === "flag-overdue" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                Alertar vencidas
              </button>
            </div>

            {reservations.length === 0 ? (
              <EmptyState
                icon={<Bike className="h-5 w-5" aria-hidden="true" />}
                title="No hay reservas todavía."
                text="Las reservas llegan cuando el pago de un pedido fue validado y se pide stock a la tienda."
              />
            ) : (
              <ul className="mt-4 space-y-3">
                {reservations.map((reservation) => {
                  const overdue = isReservationOverdue(
                    reservation.status,
                    reservation.sla_deadline,
                    now,
                  );
                  const canCancel =
                    reservation.status === "PENDING" ||
                    reservation.status === "RESERVED" ||
                    reservation.status === "OUT_OF_STOCK";
                  return (
                    <li
                      key={reservation.id}
                      className={`rounded-2xl border bg-white p-4 sm:p-5 ${
                        overdue
                          ? "border-[#b42318]/35"
                          : "border-[#15191b]/10"
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="text-base font-extrabold tracking-tight">
                              {reservation.listing_name ??
                                "Listing no disponible"}
                            </h3>
                            <span
                              className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${
                                reservation.status === "RESERVED"
                                  ? "bg-[#1f7a4d]/10 text-[#155f3a]"
                                  : reservation.status === "PENDING"
                                    ? overdue
                                      ? "bg-[#b42318]/10 text-[#912018]"
                                      : "bg-amber-500/15 text-amber-800"
                                    : reservation.status === "CANCELLED"
                                      ? "bg-[#15191b]/5 text-[#15191b]/60"
                                      : "bg-[#e2552b]/10 text-[#b53a15]"
                              }`}
                            >
                              {RESERVATION_STATUS_LABELS[reservation.status] ??
                                reservation.status}
                            </span>
                            {overdue ? (
                              <span className="rounded-full bg-[#b42318] px-2.5 py-1 text-[11px] font-bold text-white">
                                SLA vencido
                              </span>
                            ) : null}
                            {reservation.admin_alerted_at ? (
                              <span className="rounded-full bg-[#15191b]/5 px-2.5 py-1 text-[11px] font-bold text-[#15191b]/60">
                                Alertada {formatDateTime(reservation.admin_alerted_at)}
                              </span>
                            ) : null}
                          </div>
                          <p className="mt-1 text-xs text-[#15191b]/55">
                            Reserva {shortSubOrderId(reservation.sub_order_id)}
                            {" · "}
                            {reservation.store_name ?? "Tienda"}
                            {reservation.listing_sku
                              ? ` · SKU ${reservation.listing_sku}`
                              : ""}
                          </p>

                          <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-xs sm:grid-cols-4">
                            <div>
                              <dt className="text-[#15191b]/50">Cantidad</dt>
                              <dd className="font-bold">
                                {Number(reservation.quantity)}
                              </dd>
                            </div>
                            <div>
                              <dt className="text-[#15191b]/50">
                                Monto base tienda
                              </dt>
                              <dd className="font-bold">
                                {formatUsd(reservation.base_total_usd)}
                                <span className="font-normal text-[#15191b]/45">
                                  {" "}
                                  ({formatUsd(reservation.base_unit_price_usd)} c/u)
                                </span>
                              </dd>
                            </div>
                            <div>
                              <dt className="text-[#15191b]/50">SLA</dt>
                              <dd
                                className={`font-bold ${
                                  overdue ? "text-[#912018]" : ""
                                }`}
                              >
                                {slaText(reservation, now)}
                                <span className="block font-normal text-[#15191b]/45">
                                  Límite {formatDateTime(reservation.sla_deadline)}
                                </span>
                              </dd>
                            </div>
                            <div>
                              <dt className="text-[#15191b]/50">
                                PIN 1
                              </dt>
                              <dd className="font-bold">
                                {reservation.pin_1_configured
                                  ? reservation.pin_1_used_at
                                    ? "Configurado y usado"
                                    : "Configurado"
                                  : "No configurado"}
                              </dd>
                            </div>
                          </dl>

                          {reservation.resolution || reservation.notes ? (
                            <p className="mt-3 rounded-xl border border-[#15191b]/10 bg-[#f4f0e8]/70 px-3 py-2 text-xs text-[#15191b]/65">
                              {reservation.resolution
                                ? `Resolución: ${
                                    RESOLUTION_LABELS[reservation.resolution] ??
                                    reservation.resolution
                                  }`
                                : null}
                              {reservation.resolution && reservation.notes
                                ? " · "
                                : null}
                              {reservation.notes}
                            </p>
                          ) : null}
                        </div>

                        {canCancel ? (
                          <div className="flex shrink-0 flex-col gap-2">
                            <button
                              type="button"
                              onClick={() => setCancelTarget(reservation)}
                              disabled={Boolean(busy)}
                              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[#b42318]/30 bg-white px-3.5 py-2 text-xs font-bold text-[#912018] hover:bg-[#fef3f2] disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#e2552b]"
                            >
                              <XCircle
                                className="h-3.5 w-3.5"
                                aria-hidden="true"
                              />
                              Cancelar reserva
                            </button>
                            <span className="max-w-[160px] text-[10px] leading-snug text-[#15191b]/50">
                              Si estaba reservada, libera el stock reservado.
                            </span>
                          </div>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        ) : null}
      </main>

      {publishDecision ? (
        <PublishDialog
          decision={publishDecision}
          busy={busy === `publish:${publishDecision.listing.id}`}
          onClose={() => setPublishDecision(null)}
          onConfirm={(note) => void confirmPublish(note)}
        />
      ) : null}

      {kycConfirm ? (
        <ConfirmDialog
          title={
            kycConfirm.status === "verified"
              ? "Verificar KYC de la tienda"
              : "Rechazar KYC de la tienda"
          }
          confirmLabel={
            kycConfirm.status === "verified" ? "Verificar KYC" : "Rechazar KYC"
          }
          tone={kycConfirm.status === "verified" ? "positive" : "danger"}
          busy={busy === `kyc:${kycConfirm.store.id}`}
          onClose={() => setKycConfirm(null)}
          onConfirm={() => void confirmKyc()}
        >
          <p className="text-sm leading-relaxed text-[#15191b]/70">
            {kycConfirm.status === "verified"
              ? `Se marcará ${kycConfirm.store.display_name} como verificada y todos sus documentos KYC como aprobados.`
              : `Se marcará ${kycConfirm.store.display_name} como rechazada y todos sus documentos KYC como rechazados.`}
          </p>
        </ConfirmDialog>
      ) : null}

      {cancelTarget ? (
        <CancelReservationDialog
          reservation={cancelTarget}
          busy={busy === `cancel:${cancelTarget.id}`}
          onClose={() => setCancelTarget(null)}
          onConfirm={(resolution, note) =>
            void confirmCancel(resolution, note)
          }
        />
      ) : null}
    </div>
  );
}

function SummaryCard({
  icon,
  label,
  value,
  hint,
  alert = false,
}: {
  icon: ReactNode;
  label: string;
  value: number;
  hint: string;
  alert?: boolean;
}) {
  return (
    <div
      className={`rounded-2xl border bg-white p-4 ${
        alert && value > 0
          ? "border-[#b42318]/35"
          : "border-[#15191b]/10"
      }`}
    >
      <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-[#15191b]/55">
        <span className={alert && value > 0 ? "text-[#b42318]" : "text-[#e2552b]"}>
          {icon}
        </span>
        {label}
      </p>
      <p className="mt-2 text-3xl font-black leading-none tracking-tight">
        {value}
      </p>
      <p className="mt-1.5 text-[11px] text-[#15191b]/50">{hint}</p>
    </div>
  );
}

function TabButton({
  active,
  onClick,
  label,
  count,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  count: number;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-bold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#e2552b] ${
        active
          ? "bg-[#15191b] text-[#f4f0e8]"
          : "border border-[#15191b]/10 bg-white text-[#15191b]/70 hover:bg-white/70"
      }`}
    >
      {label}
      <span
        className={`rounded-full px-2 py-0.5 text-[11px] ${
          active ? "bg-[#f4f0e8]/15" : "bg-[#15191b]/5"
        }`}
      >
        {count}
      </span>
    </button>
  );
}

function StateChip({
  ok,
  okText,
  offText,
}: {
  ok: boolean;
  okText: string;
  offText: string;
}) {
  return (
    <span
      className={`rounded-full px-2.5 py-1 ${
        ok
          ? "bg-[#1f7a4d]/10 text-[#155f3a]"
          : "bg-[#15191b]/5 text-[#15191b]/55"
      }`}
    >
      {ok ? okText : offText}
    </span>
  );
}

function EmptyState({
  icon,
  title,
  text,
}: {
  icon: ReactNode;
  title: string;
  text: string;
}) {
  return (
    <div className="mt-4 flex flex-col items-center justify-center rounded-3xl border border-dashed border-[#15191b]/20 bg-white/60 px-6 py-12 text-center">
      <span className="grid h-11 w-11 place-items-center rounded-2xl bg-[#e2552b]/10 text-[#c43d16]">
        {icon}
      </span>
      <h3 className="mt-3 text-base font-extrabold">{title}</h3>
      <p className="mt-1 max-w-md text-sm text-[#15191b]/60">{text}</p>
    </div>
  );
}

function ModalShell({
  title,
  subtitle,
  children,
  footer,
  onClose,
}: {
  title: string;
  subtitle: string;
  children: ReactNode;
  footer: ReactNode;
  onClose: () => void;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#15191b]/50 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl bg-white shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-[#15191b]/10 px-5 py-4">
          <div className="min-w-0">
            <h2 className="text-lg font-black tracking-tight">{title}</h2>
            <p className="mt-0.5 break-words text-xs text-[#15191b]/55">
              {subtitle}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar"
            className="rounded-lg p-1 text-[#15191b]/45 hover:bg-[#15191b]/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#e2552b]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
        <div className="border-t border-[#15191b]/10 px-5 py-3">{footer}</div>
      </div>
    </div>
  );
}

function PublishDialog({
  decision,
  busy,
  onClose,
  onConfirm,
}: {
  decision: PublishDecision;
  busy: boolean;
  onClose: () => void;
  onConfirm: (note: string) => void;
}) {
  const [note, setNote] = useState("");
  const { listing, publish } = decision;
  return (
    <ModalShell
      title={
        publish ? "Aprobar publicación en Drostig" : "Retirar aprobación de Admin"
      }
      subtitle={`${listing.name} · ${listing.store_name ?? "Tienda"}${
        listing.sku ? ` · SKU ${listing.sku}` : ""
      }`}
      onClose={onClose}
      footer={
        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-[#15191b]/15 px-3.5 py-2 text-sm font-bold text-[#15191b]/70 hover:bg-[#15191b]/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#e2552b]"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={() => onConfirm(note)}
            disabled={busy}
            className={`inline-flex items-center gap-2 rounded-xl px-3.5 py-2 text-sm font-bold text-white disabled:opacity-60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#e2552b] ${
              publish
                ? "bg-[#1f7a4d] hover:bg-[#17603c]"
                : "bg-[#b42318] hover:bg-[#912018]"
            }`}
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
            {publish ? "Aprobar publicación" : "Retirar aprobación"}
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        <p className="text-sm leading-relaxed text-[#15191b]/70">
          {publish
            ? "El listing se publicará al público solo si además la tienda lo tiene publicado y hay stock disponible. Se registrará en la bitácora de Admin."
            : "El listing dejará de mostrarse en el catálogo público de inmediato. Se registrará en la bitácora de Admin."}
        </p>
        <div>
          <label
            htmlFor="publish-note"
            className="mb-1 block text-[11px] font-bold uppercase tracking-wide text-[#15191b]/55"
          >
            Nota de revisión (opcional)
          </label>
          <textarea
            id="publish-note"
            value={note}
            onChange={(event) => setNote(event.target.value.slice(0, 500))}
            rows={3}
            className="w-full rounded-xl border border-[#15191b]/15 bg-white px-3 py-2 text-sm outline-none focus:border-[#e2552b]"
            placeholder="Ej. Precio y compatibilidad revisados."
          />
        </div>
        <p className="rounded-xl border border-[#15191b]/10 bg-[#f4f0e8] px-3 py-2 text-[11px] text-[#15191b]/60">
          Precio base tienda {formatUsd(listing.base_price_usd)} · precio cliente{" "}
          {formatUsd(listing.public_price_usd)} · disponible{" "}
          {listing.available_stock}
        </p>
      </div>
    </ModalShell>
  );
}

function ConfirmDialog({
  title,
  confirmLabel,
  tone,
  busy,
  children,
  onClose,
  onConfirm,
}: {
  title: string;
  confirmLabel: string;
  tone: "positive" | "danger";
  busy: boolean;
  children: ReactNode;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <ModalShell
      title={title}
      subtitle="Esta decisión queda registrada con su usuario."
      onClose={onClose}
      footer={
        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-[#15191b]/15 px-3.5 py-2 text-sm font-bold text-[#15191b]/70 hover:bg-[#15191b]/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#e2552b]"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={busy}
            className={`inline-flex items-center gap-2 rounded-xl px-3.5 py-2 text-sm font-bold text-white disabled:opacity-60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#e2552b] ${
              tone === "positive"
                ? "bg-[#1f7a4d] hover:bg-[#17603c]"
                : "bg-[#b42318] hover:bg-[#912018]"
            }`}
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
            {confirmLabel}
          </button>
        </div>
      }
    >
      {children}
    </ModalShell>
  );
}

function CancelReservationDialog({
  reservation,
  busy,
  onClose,
  onConfirm,
}: {
  reservation: ReservationRow;
  busy: boolean;
  onClose: () => void;
  onConfirm: (resolution: ReservationResolution, note: string) => void;
}) {
  const [resolution, setResolution] = useState<ReservationResolution>("REFUND");
  const [note, setNote] = useState("");
  return (
    <ModalShell
      title="Cancelar reserva"
      subtitle={`Reserva ${shortSubOrderId(reservation.sub_order_id)} · ${
        reservation.listing_name ?? "Listing"
      } · ${reservation.store_name ?? "Tienda"}`}
      onClose={onClose}
      footer={
        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-[#15191b]/15 px-3.5 py-2 text-sm font-bold text-[#15191b]/70 hover:bg-[#15191b]/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#e2552b]"
          >
            Volver
          </button>
          <button
            type="button"
            onClick={() => onConfirm(resolution, note)}
            disabled={busy}
            className="inline-flex items-center gap-2 rounded-xl bg-[#b42318] px-3.5 py-2 text-sm font-bold text-white hover:bg-[#912018] disabled:opacity-60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#e2552b]"
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
            Confirmar cancelación
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        <p className="text-sm leading-relaxed text-[#15191b]/70">
          {reservation.status === "RESERVED"
            ? "La reserva está en estado RESERVED: al cancelar se libera el stock reservado en el POS."
            : `La reserva está en estado ${reservation.status}. No se toca stock porque no había reserva activa.`}
        </p>
        <div>
          <label
            htmlFor="cancel-resolution"
            className="mb-1 block text-[11px] font-bold uppercase tracking-wide text-[#15191b]/55"
          >
            Resolución
          </label>
          <select
            id="cancel-resolution"
            value={resolution}
            onChange={(event) =>
              setResolution(event.target.value as ReservationResolution)
            }
            className="w-full rounded-xl border border-[#15191b]/15 bg-white px-3 py-2 text-sm outline-none focus:border-[#e2552b]"
          >
            <option value="REFUND">Reembolso</option>
            <option value="STORE_CREDIT">Saldo a favor</option>
            <option value="OTHER">Otro</option>
          </select>
        </div>
        <div>
          <label
            htmlFor="cancel-note"
            className="mb-1 block text-[11px] font-bold uppercase tracking-wide text-[#15191b]/55"
          >
            Nota (opcional)
          </label>
          <textarea
            id="cancel-note"
            value={note}
            onChange={(event) => setNote(event.target.value.slice(0, 500))}
            rows={3}
            className="w-full rounded-xl border border-[#15191b]/15 bg-white px-3 py-2 text-sm outline-none focus:border-[#e2552b]"
            placeholder="Motivo de la cancelación"
          />
        </div>
      </div>
    </ModalShell>
  );
}
