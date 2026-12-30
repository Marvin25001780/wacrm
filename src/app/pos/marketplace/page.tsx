"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import Link from "next/link";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Loader2,
  Lock,
  Package,
  Pencil,
  RefreshCw,
  Settings2,
  Store,
  XCircle,
} from "lucide-react";

import { useAuth } from "@/hooks/use-auth";
import { PosButton, PosPageHeader } from "@/components/pos/pos-shell";
import {
  ListingDialog,
  StoreSettingsDialog,
} from "@/components/pos/marketplace/marketplace-dialogs";
import { createClient } from "@/lib/supabase/client";
import { formatUsd, toNumber } from "@/lib/pos/money";

interface Compatibility {
  brand: string;
  model: string | null;
  year_from: number | null;
  year_to: number | null;
}

interface StoreRow {
  id: string;
  display_name: string;
  rif: string | null;
  kyc_status: string;
  pickup_zone: string | null;
  pickup_address: string | null;
  is_active: boolean;
}

interface ListingRow {
  id: string;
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
  starter_stock: number | string;
  reserved_stock: number | string;
  available_stock: number | string;
  product_active: boolean;
  compatibilities: Compatibility[] | null;
}

type ReservationStatus =
  | "PENDING"
  | "RESERVED"
  | "OUT_OF_STOCK"
  | "CANCELLED"
  | "DISPATCHED";

interface ReservationRow {
  id: string;
  sub_order_id: string;
  listing_id: string | null;
  sku: string | null;
  name: string | null;
  quantity: number | string;
  base_unit_price_usd: number | string;
  base_total_usd: number | string;
  status: ReservationStatus;
  requested_at: string;
  sla_deadline: string;
  responded_at: string | null;
  reserved_at: string | null;
  overdue: boolean;
  pin_1_configured: boolean;
}

interface Summary {
  pending: number;
  reserved: number;
  out_of_stock: number;
  overdue: number;
  total: number;
}

interface Dashboard {
  store: StoreRow | null;
  listings: ListingRow[];
  reservations: ReservationRow[];
  summary: Summary;
}

const STATUS_LABEL: Record<ReservationStatus, string> = {
  PENDING: "Por confirmar",
  RESERVED: "Stock reservado",
  OUT_OF_STOCK: "Sin stock informado",
  CANCELLED: "Cancelada",
  DISPATCHED: "Despachada",
};

const STATUS_CLASS: Record<ReservationStatus, string> = {
  PENDING: "bg-amber-50 text-amber-700 border-amber-200",
  RESERVED: "bg-emerald-50 text-emerald-700 border-emerald-200",
  OUT_OF_STOCK: "bg-rose-50 text-rose-700 border-rose-200",
  CANCELLED: "bg-slate-100 text-slate-500 border-slate-200",
  DISPATCHED: "bg-indigo-50 text-indigo-700 border-indigo-200",
};

function formatDateTime(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("es-VE", {
    timeZone: "America/Caracas",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function shortId(value: string): string {
  return value ? value.slice(0, 8).toUpperCase() : "—";
}

function formatCountdown(deadline: string, now: number): string {
  const target = Date.parse(deadline);
  if (!Number.isFinite(target)) return "—";
  const diff = target - now;
  const abs = Math.abs(diff);
  const minutes = Math.floor(abs / 60_000);
  const seconds = Math.floor((abs % 60_000) / 1000);
  const text = `${minutes}:${String(seconds).padStart(2, "0")}`;
  return diff >= 0 ? `vence en ${text}` : `vencida hace ${text}`;
}

function compatLabel(list: Compatibility[] | null): string {
  if (!list || list.length === 0) return "Universal / sin modelo";
  return list
    .map((item) => {
      const range =
        item.year_from && item.year_to
          ? item.year_from === item.year_to
            ? ` ${item.year_from}`
            : ` ${item.year_from}-${item.year_to}`
          : item.year_from
            ? ` ${item.year_from}+`
            : item.year_to
              ? ` hasta ${item.year_to}`
              : "";
      return `${item.brand}${item.model ? ` ${item.model}` : ""}${range}`;
    })
    .join(" · ");
}

export default function MarketplacePage() {
  const { accountId } = useAuth();
  const [data, setData] = useState<Dashboard | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [listingBusyId, setListingBusyId] = useState<string | null>(null);
  const [storeDialogOpen, setStoreDialogOpen] = useState(false);
  const [editingListing, setEditingListing] = useState<ListingRow | null>(null);
  const [tab, setTab] = useState<"reservas" | "catalogo">("reservas");
  const [now, setNow] = useState(() => Date.now());
  const requestSeq = useRef(0);

  const load = useCallback(async () => {
    if (!accountId) return;
    const seq = ++requestSeq.current;
    const supabase = createClient();
    const { data: result, error: rpcError } = await supabase.rpc(
      "mkt_store_dashboard",
    );
    if (seq !== requestSeq.current) return;

    setError(null);
    if (rpcError) {
      setError(rpcError.message);
      setLoading(false);
      return;
    }
    const payload = (result ?? null) as Dashboard | null;
    setData(
      payload
        ? {
            store: payload.store ?? null,
            listings: payload.listings ?? [],
            reservations: payload.reservations ?? [],
            summary:
              payload.summary ?? {
                pending: 0,
                reserved: 0,
                out_of_stock: 0,
                overdue: 0,
                total: 0,
              },
          }
        : null,
    );
    setLoading(false);
  }, [accountId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- carga inicial de la bandeja
    void load();
  }, [load]);

  // Reloj para el contador de SLA (15 min).
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  // Refresco periódico suave; el websocket de Supabase no cubre las
  // RPC con SECURITY DEFINER, así que consultamos cada 30 s.
  useEffect(() => {
    const timer = window.setInterval(() => void load(), 30_000);
    return () => window.clearInterval(timer);
  }, [load]);

  async function confirmReservation(
    reservation: ReservationRow,
    decision: "RESERVE" | "OUT_OF_STOCK",
  ) {
    if (busyId) return;
    if (decision === "OUT_OF_STOCK") {
      const ok = window.confirm(
        `¿Informar sin stock para "${reservation.name ?? "esta pieza"}"?\n\nNo se toca el inventario. El Admin decidirá cancelar y reembolsar o dejar saldo a favor del cliente.`,
      );
      if (!ok) return;
    } else {
      const ok = window.confirm(
        `¿Reservar ${toNumber(reservation.quantity)} unidad(es) de "${reservation.name ?? "esta pieza"}"?\n\nSe compromete stock del POS para este pedido.`,
      );
      if (!ok) return;
    }

    setBusyId(reservation.id);
    setError(null);
    setMessage(null);
    const supabase = createClient();
    const { error: rpcError } = await supabase.rpc(
      "mkt_confirm_reservation",
      {
        p_reservation_id: reservation.id,
        p_decision: decision,
      },
    );
    if (rpcError) {
      setError(rpcError.message);
      setBusyId(null);
      return;
    }
    setMessage(
      decision === "RESERVE"
        ? "Stock reservado correctamente. El pedido sigue su curso."
        : "Se informó al Admin que no hay stock para esta pieza.",
    );
    await load();
    setBusyId(null);
  }

  async function toggleStorePublication(listing: ListingRow) {
    if (listingBusyId) return;
    const next = !listing.is_published_store;
    setListingBusyId(listing.id);
    setError(null);
    setMessage(null);
    const supabase = createClient();
    const { error: updateError } = await supabase
      .from("mkt_listings")
      .update({ is_published_store: next })
      .eq("id", listing.id)
      .select("id")
      .single();
    if (updateError) {
      setError(updateError.message);
      setListingBusyId(null);
      return;
    }
    setMessage(
      next
        ? listing.is_published_admin
          ? `"${listing.name}" quedó visible en el marketplace.`
          : `"${listing.name}" quedó publicada por la tienda, pero Admin retiró su aprobación.`
        : `"${listing.name}" quedó oculta en el marketplace.`,
    );
    await load();
    setListingBusyId(null);
  }

  const reservations = useMemo(() => data?.reservations ?? [], [data]);
  const listings = useMemo(() => data?.listings ?? [], [data]);
  const pending = useMemo(
    () => reservations.filter((item) => item.status === "PENDING"),
    [reservations],
  );
  const history = useMemo(
    () => reservations.filter((item) => item.status !== "PENDING"),
    [reservations],
  );
  const publishedListings = useMemo(
    () =>
      listings.filter(
        (listing) =>
          listing.is_active &&
          listing.is_published_store &&
          listing.is_published_admin &&
          toNumber(listing.available_stock) > 0,
      ).length,
    [listings],
  );

  if (loading) {
    return (
      <div className="flex items-center justify-center py-16 text-slate-400">
        <Loader2 className="h-5 w-5 animate-spin" />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <PosPageHeader
        title="Marketplace Drostig"
        subtitle="Repuestos de moto: confirma stock de las reservas y revisa tu catálogo publicado."
        actions={
          <PosButton variant="outline" onClick={() => void load()}>
            <RefreshCw className="h-4 w-4" />
            Actualizar
          </PosButton>
        }
      />

      {error ? (
        <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      ) : null}

      {message ? (
        <div className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-700">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{message}</span>
        </div>
      ) : null}

      <div className="flex items-start gap-2 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-600">
        <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
        <p>
          Privacidad Drostig: la tienda solo ve piezas, cantidades, su monto
          base (sin el 4% del marketplace) y el PIN 1. Nexus no comparte con la
          tienda el nombre, teléfono o dirección del cliente final, el precio
          final ni la factura del marketplace. Los repuestos activos de tu
          inventario se publican automáticamente en el catálogo público;
          puedes ocultarlos aquí y Admin puede retirarlos como moderación.
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <SummaryCard
          label="Por confirmar"
          value={data?.summary.pending ?? 0}
          icon={<Clock className="h-4 w-4" />}
          tone={data?.summary.pending ? "amber" : "slate"}
        />
        <SummaryCard
          label="Reservas vencidas (SLA 15 min)"
          value={data?.summary.overdue ?? 0}
          icon={<AlertTriangle className="h-4 w-4" />}
          tone={data?.summary.overdue ? "rose" : "slate"}
        />
        <SummaryCard
          label="Stock reservado"
          value={data?.summary.reserved ?? 0}
          icon={<CheckCircle2 className="h-4 w-4" />}
          tone="emerald"
        />
        <SummaryCard
          label="Sin stock informado"
          value={data?.summary.out_of_stock ?? 0}
          icon={<XCircle className="h-4 w-4" />}
          tone="slate"
        />
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-sm font-bold text-slate-800">
            <Store className="h-4 w-4 text-[#3f3fd8]" />
            {data?.store?.display_name ?? "Tienda sin configurar"}
          </div>
          {data?.store ? (
            <div className="flex flex-wrap items-center gap-2 text-[11px]">
              <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 font-semibold text-slate-600">
                RIF: {data.store.rif ?? "—"}
              </span>
              <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 font-semibold text-slate-600">
                KYC: {data.store.kyc_status}
              </span>
              <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 font-semibold text-slate-600">
                Zona: {data.store.pickup_zone ?? "—"}
              </span>
              <span
                className={`rounded-full px-2.5 py-1 font-bold ${
                  data.store.is_active
                    ? "bg-emerald-50 text-emerald-700"
                    : "bg-slate-100 text-slate-500"
                }`}
              >
                {data.store.is_active ? "Tienda activa" : "Tienda inactiva"}
              </span>
              <PosButton
                variant="outline"
                onClick={() => setStoreDialogOpen(true)}
              >
                <Settings2 className="h-4 w-4" />
                Configurar tienda
              </PosButton>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-slate-500">
                Carga productos en tu inventario o importa tu plantilla para
                crear la tienda y sus listings.
              </span>
              <PosButton
                variant="outline"
                onClick={() => setStoreDialogOpen(true)}
              >
                <Settings2 className="h-4 w-4" />
                Crear tienda
              </PosButton>
            </div>
          )}
        </div>
        {!data?.store ? (
          <div className="mt-3 flex flex-wrap items-center gap-3 rounded-xl border border-dashed border-slate-200 px-4 py-3 text-xs text-slate-500">
            <span>
              Sube tu plantilla Drostig (CSV o Excel) desde Catálogo →
              Importar. Las piezas quedan listas para revisión de Admin.
            </span>
            <Link
              href="/pos/catalogo"
              className="font-bold text-[#3f3fd8] hover:underline"
            >
              Ir al catálogo
            </Link>
          </div>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <TabButton
          active={tab === "reservas"}
          onClick={() => setTab("reservas")}
          label={`Reservas (${pending.length} por confirmar)`}
        />
        <TabButton
          active={tab === "catalogo"}
          onClick={() => setTab("catalogo")}
          label={`Catálogo (${listings.length} · ${publishedListings} publicados)`}
        />
      </div>

      {tab === "reservas" ? (
        <div className="space-y-4">
          <section className="rounded-2xl border border-slate-200 bg-white">
            <header className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
              <div>
                <h2 className="text-sm font-bold text-slate-800">
                  Reservas por confirmar
                </h2>
                <p className="text-[11px] text-slate-500">
                  Confirma si tienes stock dentro de 15 minutos. Si el SLA
                  vence, se alerta al Admin; la reserva no se cancela sola.
                </p>
              </div>
            </header>
            {pending.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 px-4 py-10 text-center text-xs text-slate-400">
                <Package className="h-6 w-6" />
                No hay reservas pendientes por confirmar.
              </div>
            ) : (
              <ul className="divide-y divide-slate-100">
                {pending.map((reservation) => {
                  const deadlineMs = Date.parse(reservation.sla_deadline);
                  const isOverdue =
                    Date.parse(reservation.sla_deadline) < now ||
                    reservation.overdue;
                  const busy = busyId === reservation.id;
                  return (
                    <li key={reservation.id} className="px-4 py-4">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-[10px] font-bold text-slate-400">
                              Pedido {shortId(reservation.sub_order_id)}
                            </span>
                            <span
                              className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${STATUS_CLASS.PENDING}`}
                            >
                              {STATUS_LABEL.PENDING}
                            </span>
                            {isOverdue ? (
                              <span className="rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-[10px] font-bold text-rose-700">
                                SLA vencido · Admin alertado
                              </span>
                            ) : (
                              <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-700">
                                {Number.isFinite(deadlineMs)
                                  ? formatCountdown(
                                      reservation.sla_deadline,
                                      now,
                                    )
                                  : "SLA 15 min"}
                              </span>
                            )}
                          </div>
                          <p className="mt-1 text-sm font-bold text-slate-800">
                            {reservation.name ?? "Pieza"}
                          </p>
                          <p className="mt-0.5 text-xs text-slate-500">
                            SKU {reservation.sku ?? "—"} · Cantidad{" "}
                            <strong>{toNumber(reservation.quantity)}</strong> ·
                            Tu monto base:{" "}
                            <strong>
                              {formatUsd(
                                toNumber(reservation.base_total_usd),
                              )}
                            </strong>{" "}
                            ({formatUsd(toNumber(reservation.base_unit_price_usd))}{" "}
                            c/u)
                          </p>
                          <p className="mt-1 text-[11px] text-slate-400">
                            Solicitada {formatDateTime(reservation.requested_at)}
                            {reservation.pin_1_configured
                              ? " · PIN 1 configurado para la entrega"
                              : ""}
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <PosButton
                            onClick={() =>
                              void confirmReservation(reservation, "RESERVE")
                            }
                            disabled={busy}
                          >
                            {busy ? (
                              <Loader2 className="h-4 w-4 animate-spin" />
                            ) : (
                              <CheckCircle2 className="h-4 w-4" />
                            )}
                            Confirmar stock
                          </PosButton>
                          <PosButton
                            variant="outline"
                            onClick={() =>
                              void confirmReservation(
                                reservation,
                                "OUT_OF_STOCK",
                              )
                            }
                            disabled={busy}
                          >
                            <XCircle className="h-4 w-4" />
                            Sin stock
                          </PosButton>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <section className="rounded-2xl border border-slate-200 bg-white">
            <header className="border-b border-slate-100 px-4 py-3">
              <h2 className="text-sm font-bold text-slate-800">
                Historial de reservas
              </h2>
              <p className="text-[11px] text-slate-500">
                Respuestas ya enviadas. El despacho y la entrega los coordina
                Nexus con el motorizado.
              </p>
            </header>
            {history.length === 0 ? (
              <div className="px-4 py-8 text-center text-xs text-slate-400">
                Todavía no hay reservas respondidas.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[720px] text-left text-xs">
                  <thead className="bg-slate-50 text-[10px] uppercase tracking-wide text-slate-500">
                    <tr>
                      <th className="px-4 py-2">Pedido</th>
                      <th className="px-4 py-2">Pieza</th>
                      <th className="px-4 py-2 text-right">Cantidad</th>
                      <th className="px-4 py-2 text-right">Monto base</th>
                      <th className="px-4 py-2">Estado</th>
                      <th className="px-4 py-2">Respondida</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {history.slice(0, 100).map((reservation) => (
                      <tr key={reservation.id}>
                        <td className="px-4 py-2 font-mono text-[10px] text-slate-400">
                          {shortId(reservation.sub_order_id)}
                        </td>
                        <td className="px-4 py-2 font-semibold text-slate-700">
                          {reservation.name ?? "—"}
                          <span className="ml-1 text-[10px] font-normal text-slate-400">
                            {reservation.sku ?? ""}
                          </span>
                        </td>
                        <td className="px-4 py-2 text-right text-slate-600">
                          {toNumber(reservation.quantity)}
                        </td>
                        <td className="px-4 py-2 text-right text-slate-600">
                          {formatUsd(toNumber(reservation.base_total_usd))}
                        </td>
                        <td className="px-4 py-2">
                          <span
                            className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${STATUS_CLASS[reservation.status] ?? "border-slate-200 bg-slate-100 text-slate-500"}`}
                          >
                            {STATUS_LABEL[reservation.status] ??
                              reservation.status}
                          </span>
                        </td>
                        <td className="px-4 py-2 text-slate-500">
                          {formatDateTime(reservation.responded_at)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      ) : (
        <section className="rounded-2xl border border-slate-200 bg-white">
          <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
            <div>
              <h2 className="text-sm font-bold text-slate-800">
                Catálogo de repuestos
              </h2>
              <p className="text-[11px] text-slate-500">
                Precio al cliente = costo base × 1.04 (el 4% es del
                marketplace). El stock disponible es físico menos reservado.
              </p>
            </div>
            <Link
              href="/pos/catalogo"
              className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-bold text-slate-600 hover:bg-slate-50"
            >
              Importar / editar catálogo
            </Link>
          </header>
          {listings.length === 0 ? (
            <div className="px-4 py-10 text-center text-xs text-slate-400">
              Aún no hay repuestos cargados. Los productos que cargues o
              importes en Catálogo (inventario) aparecen aquí automáticamente.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[900px] text-left text-xs">
                <thead className="bg-slate-50 text-[10px] uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-4 py-2">Pieza</th>
                    <th className="px-4 py-2">SKU</th>
                    <th className="px-4 py-2">Compatibilidad</th>
                    <th className="px-4 py-2 text-right">Costo base</th>
                    <th className="px-4 py-2 text-right">Cliente (+4%)</th>
                    <th className="px-4 py-2 text-right">Stock</th>
                    <th className="px-4 py-2">Publicación</th>
                    <th className="px-4 py-2 text-right">Acciones</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {listings.map((listing) => {
                    const publicOk =
                      listing.is_active &&
                      listing.is_published_store &&
                      listing.is_published_admin &&
                      toNumber(listing.available_stock) > 0 &&
                      listing.product_active;
                    return (
                      <tr key={listing.id}>
                        <td className="px-4 py-2 font-semibold text-slate-700">
                          {listing.name}
                          {listing.is_electrical ? (
                            <span className="ml-1 rounded bg-amber-100 px-1 py-0.5 text-[9px] font-bold text-amber-700">
                              ELÉCTRICA
                            </span>
                          ) : null}
                          {listing.shelf_location ? (
                            <span className="ml-1 text-[10px] font-normal text-slate-400">
                              · Estante {listing.shelf_location}
                            </span>
                          ) : null}
                        </td>
                        <td className="px-4 py-2 font-mono text-[10px] text-slate-500">
                          {listing.sku ?? "—"}
                        </td>
                        <td className="px-4 py-2 text-slate-500">
                          {compatLabel(listing.compatibilities)}
                        </td>
                        <td className="px-4 py-2 text-right text-slate-600">
                          {formatUsd(toNumber(listing.base_price_usd))}
                        </td>
                        <td className="px-4 py-2 text-right font-semibold text-teal-700">
                          {formatUsd(toNumber(listing.public_price_usd))}
                        </td>
                        <td className="px-4 py-2 text-right text-slate-600">
                          <span className="font-semibold">
                            {toNumber(listing.available_stock)}
                          </span>{" "}
                          disp.
                          <span className="block text-[10px] text-slate-400">
                            {toNumber(listing.starter_stock)} físico ·{" "}
                            {toNumber(listing.reserved_stock)} reservado
                          </span>
                        </td>
                        <td className="px-4 py-2">
                          <div className="flex flex-col gap-1">
                            <span
                              className={`w-fit rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                                publicOk
                                  ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                                  : "border-slate-200 bg-slate-50 text-slate-500"
                              }`}
                            >
                              {publicOk ? "Visible al público" : "No visible"}
                            </span>
                            <span className="text-[10px] text-slate-400">
                              Tienda:{" "}
                              {listing.is_active && listing.is_published_store
                                ? "publicada"
                                : "oculta"}{" "}
                              · Admin:{" "}
                              {listing.is_published_admin
                                ? "aprobada"
                                : "pendiente"}
                            </span>
                          </div>
                        </td>
                        <td className="px-4 py-2">
                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                void toggleStorePublication(listing)
                              }
                              disabled={
                                listingBusyId === listing.id ||
                                Boolean(listingBusyId)
                              }
                              className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-[11px] font-bold text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                            >
                              {listingBusyId === listing.id
                                ? "Guardando…"
                                : listing.is_published_store
                                  ? "Ocultar"
                                  : "Publicar"}
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingListing(listing)}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-[11px] font-bold text-slate-600 hover:bg-slate-50"
                            >
                              <Pencil className="h-3 w-3" />
                              Editar
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {storeDialogOpen ? (
        <StoreSettingsDialog
          accountId={accountId}
          onClose={() => setStoreDialogOpen(false)}
          onSaved={() => {
            setStoreDialogOpen(false);
            setMessage("Datos de la tienda guardados.");
            void load();
          }}
        />
      ) : null}

      {editingListing ? (
        <ListingDialog
          listing={editingListing}
          onClose={() => setEditingListing(null)}
          onSaved={() => {
            setEditingListing(null);
            setMessage("Repuesto actualizado.");
            void load();
          }}
        />
      ) : null}
    </div>
  );
}

function SummaryCard({
  label,
  value,
  icon,
  tone,
}: {
  label: string;
  value: number;
  icon: ReactNode;
  tone: "amber" | "rose" | "emerald" | "slate";
}) {
  const tones: Record<typeof tone, string> = {
    amber: "border-amber-200 bg-amber-50/60 text-amber-700",
    rose: "border-rose-200 bg-rose-50/60 text-rose-700",
    emerald: "border-emerald-200 bg-emerald-50/60 text-emerald-700",
    slate: "border-slate-200 bg-white text-slate-600",
  };
  return (
    <div className={`rounded-2xl border p-4 ${tones[tone]}`}>
      <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide">
        {icon}
        {label}
      </div>
      <p className="mt-1 text-2xl font-black tracking-tight">{value}</p>
    </div>
  );
}

function TabButton({
  active,
  onClick,
  label,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`rounded-full px-3.5 py-1.5 text-xs font-bold transition-colors ${
        active
          ? "bg-[#3f3fd8] text-white"
          : "border border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
      }`}
    >
      {label}
    </button>
  );
}
