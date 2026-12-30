// ============================================================
// GET /api/drostig/admin/overview
//
// Resumen completo para el Admin de plataforma de Drostig:
// tiendas + KYC, listings con stock y doble llave, y reservas con
// su SLA. Solo correos en DROSTIG_ADMIN_EMAILS. Usa service_role
// porque el Admin de Drostig no pertenece a la cuenta de la tienda;
// nunca se devuelve el hash del PIN.
// ============================================================

import { NextResponse } from "next/server";

import {
  adminErrorResponse,
  requireDrostigAdmin,
} from "@/lib/drostig/admin-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CHUNK = 150;

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

interface AccountRow {
  id: string;
  name: string | null;
  slug: string | null;
}

interface DocRow {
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
  published_by: string | null;
  updated_at: string;
}

interface ProductRow {
  id: string;
  stock: number | string;
  reserved_stock: number | string | null;
  active: boolean;
  kind: string;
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
  pin_1_hash: string | null;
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
}

export async function GET() {
  try {
    const { admin, email } = await requireDrostigAdmin();

    const [storesRes, listingsRes, reservationsRes, docsRes, accountsRes] =
      await Promise.all([
        admin
          .from("mkt_stores")
          .select("*")
          .order("created_at", { ascending: false }),
        admin
          .from("mkt_listings")
          .select("*")
          .order("name", { ascending: true }),
        admin
          .from("mkt_reservations")
          .select("*")
          .order("requested_at", { ascending: false })
          .limit(300),
        admin
          .from("mkt_store_kyc_documents")
          .select("*")
          .order("created_at", { ascending: false }),
        admin.from("accounts").select("id,name,slug"),
      ]);

    const firstError =
      storesRes.error ??
      listingsRes.error ??
      reservationsRes.error ??
      docsRes.error ??
      accountsRes.error;
    if (firstError) throw firstError;

    const stores = (storesRes.data ?? []) as unknown as StoreRow[];
    const listings = (listingsRes.data ?? []) as unknown as ListingRow[];
    const reservations =
      (reservationsRes.data ?? []) as unknown as ReservationRow[];
    const docs = (docsRes.data ?? []) as unknown as DocRow[];
    const accounts = (accountsRes.data ?? []) as unknown as AccountRow[];

    const productIds = Array.from(new Set(listings.map((l) => l.pos_product_id)));
    const products: ProductRow[] = [];
    for (const part of chunk(productIds, CHUNK)) {
      if (part.length === 0) continue;
      const { data, error } = await admin
        .from("pos_products")
        .select("id,stock,reserved_stock,active,kind")
        .in("id", part);
      if (error) throw error;
      products.push(...((data ?? []) as unknown as ProductRow[]));
    }

    const accountById = new Map(accounts.map((a) => [a.id, a]));
    const storeById = new Map(stores.map((s) => [s.id, s]));
    const productById = new Map(products.map((p) => [p.id, p]));
    const listingById = new Map(listings.map((l) => [l.id, l]));
    const docsByStore = new Map<string, DocRow[]>();
    for (const doc of docs) {
      const list = docsByStore.get(doc.store_id) ?? [];
      list.push(doc);
      docsByStore.set(doc.store_id, list);
    }

    const storesOut = stores.map((store) => {
      const account = accountById.get(store.account_id);
      return {
        ...store,
        account_name: account?.name ?? null,
        account_slug: account?.slug ?? null,
        documents: docsByStore.get(store.id) ?? [],
      };
    });

    const listingsOut = listings.map((listing) => {
      const account = accountById.get(listing.account_id);
      const store = storeById.get(listing.store_id);
      const product = productById.get(listing.pos_product_id);
      const stock = Number(product?.stock ?? 0);
      const reserved = Number(product?.reserved_stock ?? 0);
      return {
        ...listing,
        account_name: account?.name ?? null,
        store_name: store?.display_name ?? null,
        stock,
        reserved_stock: reserved,
        available_stock: Math.max(stock - reserved, 0),
        product_active: Boolean(product?.active),
      };
    });

    const reservationsOut = reservations.map((reservation) => {
      const account = accountById.get(reservation.account_id);
      const store = storeById.get(reservation.store_id);
      const listing = listingById.get(reservation.listing_id);
      const { pin_1_hash: pin1Hash, ...rest } = reservation;
      return {
        ...rest,
        account_name: account?.name ?? null,
        store_name: store?.display_name ?? null,
        listing_name: listing?.name ?? null,
        listing_sku: listing?.sku ?? null,
        pin_1_configured: Boolean(pin1Hash),
      };
    });

    const now = Date.now();
    const pendingAdmin = listingsOut.filter(
      (l) => l.is_active && l.is_published_store && !l.is_published_admin,
    ).length;
    const publishedPublic = listingsOut.filter(
      (l) =>
        l.is_active &&
        l.is_published_store &&
        l.is_published_admin &&
        l.product_active &&
        l.available_stock > 0,
    ).length;
    const overdue = reservationsOut.filter(
      (r) =>
        r.status === "PENDING" &&
        typeof r.sla_deadline === "string" &&
        Date.parse(r.sla_deadline) < now,
    ).length;
    const unalertedOverdue = reservationsOut.filter(
      (r) =>
        r.status === "PENDING" &&
        typeof r.sla_deadline === "string" &&
        Date.parse(r.sla_deadline) < now &&
        !r.admin_alerted_at,
    ).length;

    return NextResponse.json({
      admin_email: email,
      generated_at: new Date().toISOString(),
      stores: storesOut,
      listings: listingsOut,
      reservations: reservationsOut,
      summary: {
        stores: storesOut.length,
        stores_pending_kyc: storesOut.filter(
          (s) => s.kyc_status === "pending" || s.kyc_status === "submitted",
        ).length,
        listings: listingsOut.length,
        listings_pending_admin: pendingAdmin,
        listings_published: publishedPublic,
        reservations: reservationsOut.length,
        reservations_pending: reservationsOut.filter(
          (r) => r.status === "PENDING",
        ).length,
        reservations_overdue: overdue,
        reservations_overdue_unalerted: unalertedOverdue,
      },
    });
  } catch (error) {
    const mapped = adminErrorResponse(error);
    return NextResponse.json(
      { error: mapped.error },
      { status: mapped.status },
    );
  }
}
