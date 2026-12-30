"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Loader2, X } from "lucide-react";

import { createClient } from "@/lib/supabase/client";
import { formatUsd, toNumber } from "@/lib/pos/money";

const inputClass =
  "w-full rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none focus:border-[#3f3fd8]";
const labelClass =
  "mb-1 block text-[11px] font-bold uppercase tracking-wide text-slate-500";

function DialogShell({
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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
        <div className="flex items-start justify-between border-b border-slate-100 px-5 py-4">
          <div>
            <h2 className="text-lg font-black text-slate-900">{title}</h2>
            <p className="text-xs text-slate-500">{subtitle}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
        <div className="border-t border-slate-100 px-5 py-3">{footer}</div>
      </div>
    </div>
  );
}

function nullable(value: string): string | null {
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

interface StoreForm {
  display_name: string;
  legal_name: string;
  rif: string;
  representative_name: string;
  representative_document: string;
  private_phone: string;
  pickup_zone: string;
  pickup_address: string;
  is_active: boolean;
}

const EMPTY_STORE: StoreForm = {
  display_name: "",
  legal_name: "",
  rif: "",
  representative_name: "",
  representative_document: "",
  private_phone: "",
  pickup_zone: "",
  pickup_address: "",
  is_active: true,
};

export function StoreSettingsDialog({
  accountId,
  onClose,
  onSaved,
}: {
  accountId: string | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [form, setForm] = useState<StoreForm>(EMPTY_STORE);
  const [storeId, setStoreId] = useState<string | null>(null);
  const [kycStatus, setKycStatus] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function run() {
      if (!accountId) {
        setLoading(false);
        return;
      }
      const supabase = createClient();
      const { data, error: loadError } = await supabase
        .from("mkt_stores")
        .select(
          "id,display_name,legal_name,rif,representative_name,representative_document,private_phone,pickup_zone,pickup_address,is_active,kyc_status",
        )
        .eq("account_id", accountId)
        .maybeSingle();

      if (cancelled) return;

      if (loadError) {
        setError(loadError.message);
        setLoading(false);
        return;
      }

      if (data) {
        setStoreId(data.id as string);
        setKycStatus((data.kyc_status as string | null) ?? null);
        setForm({
          display_name: (data.display_name as string | null) ?? "",
          legal_name: (data.legal_name as string | null) ?? "",
          rif: (data.rif as string | null) ?? "",
          representative_name:
            (data.representative_name as string | null) ?? "",
          representative_document:
            (data.representative_document as string | null) ?? "",
          private_phone: (data.private_phone as string | null) ?? "",
          pickup_zone: (data.pickup_zone as string | null) ?? "",
          pickup_address: (data.pickup_address as string | null) ?? "",
          is_active: Boolean(data.is_active),
        });
      }
      setLoading(false);
    }

    void run();
    return () => {
      cancelled = true;
    };
  }, [accountId]);

  function update<K extends keyof StoreForm>(key: K, value: StoreForm[K]) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  async function save() {
    if (saving) return;
    const displayName = form.display_name.trim();
    if (displayName.length < 2) {
      setError("El nombre público de la tienda debe tener al menos 2 caracteres.");
      return;
    }
    if (!storeId && !accountId) {
      setError("No se encontró el negocio activo.");
      return;
    }

    setSaving(true);
    setError(null);
    const supabase = createClient();
    const payload = {
      display_name: displayName,
      legal_name: nullable(form.legal_name),
      rif: nullable(form.rif),
      representative_name: nullable(form.representative_name),
      representative_document: nullable(form.representative_document),
      private_phone: nullable(form.private_phone),
      pickup_zone: nullable(form.pickup_zone),
      pickup_address: nullable(form.pickup_address),
      is_active: form.is_active,
    };

    const result = storeId
      ? await supabase
          .from("mkt_stores")
          .update(payload)
          .eq("id", storeId)
          .select("id")
          .single()
      : await supabase
          .from("mkt_stores")
          .insert({ account_id: accountId, ...payload })
          .select("id")
          .single();

    if (result.error) {
      setError(result.error.message);
      setSaving(false);
      return;
    }
    onSaved();
  }

  return (
    <DialogShell
      title={storeId ? "Configurar tienda" : "Crear tienda Drostig"}
      subtitle="Datos de la tienda para el marketplace. El teléfono privado es solo para Nexus/Admin, nunca se muestra al público."
      onClose={onClose}
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] text-slate-400">
            {kycStatus
              ? `KYC: ${kycStatus}. La verificación la revisa Nexus/Admin.`
              : "La cuenta nace pendiente de verificación KYC."}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-slate-200 px-3.5 py-2 text-sm font-bold text-slate-600 hover:bg-slate-50"
            >
              Cancelar
            </button>
            <button
              type="button"
              onClick={() => void save()}
              disabled={saving || loading}
              className="inline-flex items-center gap-2 rounded-xl bg-[#3f3fd8] px-3.5 py-2 text-sm font-bold text-white hover:bg-[#3535c4] disabled:opacity-60"
            >
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              Guardar tienda
            </button>
          </div>
        </div>
      }
    >
      {loading ? (
        <div className="flex items-center justify-center py-10 text-slate-400">
          <Loader2 className="h-5 w-5 animate-spin" />
        </div>
      ) : (
        <div className="space-y-4">
          {error ? (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              {error}
            </div>
          ) : null}

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label className={labelClass}>Nombre público de la tienda *</label>
              <input
                className={inputClass}
                value={form.display_name}
                onChange={(event) => update("display_name", event.target.value)}
                placeholder="Ej. Motoshop Chacao"
              />
            </div>
            <div>
              <label className={labelClass}>Razón social</label>
              <input
                className={inputClass}
                value={form.legal_name}
                onChange={(event) => update("legal_name", event.target.value)}
              />
            </div>
            <div>
              <label className={labelClass}>RIF</label>
              <input
                className={inputClass}
                value={form.rif}
                onChange={(event) => update("rif", event.target.value)}
                placeholder="J-12345678-9"
              />
            </div>
            <div>
              <label className={labelClass}>Representante</label>
              <input
                className={inputClass}
                value={form.representative_name}
                onChange={(event) =>
                  update("representative_name", event.target.value)
                }
              />
            </div>
            <div>
              <label className={labelClass}>Cédula del representante</label>
              <input
                className={inputClass}
                value={form.representative_document}
                onChange={(event) =>
                  update("representative_document", event.target.value)
                }
              />
            </div>
            <div>
              <label className={labelClass}>Teléfono privado</label>
              <input
                className={inputClass}
                value={form.private_phone}
                onChange={(event) =>
                  update("private_phone", event.target.value)
                }
                placeholder="Solo visible para Nexus/Admin"
              />
            </div>
            <div>
              <label className={labelClass}>Zona de retiro</label>
              <input
                className={inputClass}
                value={form.pickup_zone}
                onChange={(event) => update("pickup_zone", event.target.value)}
                placeholder="Zona 1, Zona 2 o Zona 3"
              />
            </div>
            <div className="sm:col-span-2">
              <label className={labelClass}>Dirección de retiro</label>
              <textarea
                className={`${inputClass} min-h-20`}
                value={form.pickup_address}
                onChange={(event) =>
                  update("pickup_address", event.target.value)
                }
              />
            </div>
          </div>

          <label className="flex items-center gap-2 text-xs font-semibold text-slate-700">
            <input
              type="checkbox"
              checked={form.is_active}
              onChange={(event) => update("is_active", event.target.checked)}
            />
            Tienda activa (si se desactiva, deja de venderse en el marketplace)
          </label>

          <p className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-500">
            El precio final al cliente es el precio base del repuesto × 1.04.
            Nexus calcula ese precio, cobra, emite la factura y nunca comparte
            con la tienda los datos del cliente final.
          </p>
        </div>
      )}
    </DialogShell>
  );
}

export interface EditableListing {
  id: string;
  name: string;
  sku: string | null;
  synonyms: string | null;
  shelf_location: string | null;
  is_electrical: boolean;
  base_price_usd: number | string;
  is_active: boolean;
  is_published_store: boolean;
  is_published_admin: boolean;
  starter_stock: number | string;
  reserved_stock: number | string;
  available_stock: number | string;
}

export function ListingDialog({
  listing,
  onClose,
  onSaved,
}: {
  listing: EditableListing;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(listing.name ?? "");
  const [synonyms, setSynonyms] = useState(listing.synonyms ?? "");
  const [shelfLocation, setShelfLocation] = useState(
    listing.shelf_location ?? "",
  );
  const [isElectrical, setIsElectrical] = useState(listing.is_electrical);
  const [basePrice, setBasePrice] = useState(
    String(toNumber(listing.base_price_usd)),
  );
  const [isActive, setIsActive] = useState(listing.is_active);
  const [isPublishedStore, setIsPublishedStore] = useState(
    listing.is_published_store,
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const baseNumber = Number(basePrice.replace(",", "."));
  const publicPreview =
    Number.isFinite(baseNumber) && baseNumber >= 0
      ? Math.round(baseNumber * 1.04 * 100) / 100
      : null;

  async function save() {
    if (saving) return;
    const cleanName = name.trim();
    if (cleanName.length < 2) {
      setError("El nombre de la pieza debe tener al menos 2 caracteres.");
      return;
    }
    if (!Number.isFinite(baseNumber) || baseNumber < 0) {
      setError("El costo base debe ser un número mayor o igual a cero.");
      return;
    }

    setSaving(true);
    setError(null);
    const supabase = createClient();
    const { error: updateError } = await supabase
      .from("mkt_listings")
      .update({
        name: cleanName,
        synonyms: nullable(synonyms),
        shelf_location: nullable(shelfLocation),
        is_electrical: isElectrical,
        base_price_usd: Math.round(baseNumber * 100) / 100,
        is_active: isActive,
        is_published_store: isPublishedStore,
      })
      .eq("id", listing.id)
      .select("id")
      .single();

    if (updateError) {
      setError(updateError.message);
      setSaving(false);
      return;
    }
    onSaved();
  }

  return (
    <DialogShell
      title="Editar repuesto"
      subtitle={`SKU ${listing.sku ?? "sin SKU"} · stock disponible ${toNumber(listing.available_stock)} (físico ${toNumber(listing.starter_stock)} − reservado ${toNumber(listing.reserved_stock)})`}
      onClose={onClose}
      footer={
        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-slate-200 px-3.5 py-2 text-sm font-bold text-slate-600 hover:bg-slate-50"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={() => void save()}
            disabled={saving}
            className="inline-flex items-center gap-2 rounded-xl bg-[#3f3fd8] px-3.5 py-2 text-sm font-bold text-white hover:bg-[#3535c4] disabled:opacity-60"
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            Guardar cambios
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        {error ? (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
            {error}
          </div>
        ) : null}

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <label className={labelClass}>Nombre de la pieza *</label>
            <input
              className={inputClass}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <div className="sm:col-span-2">
            <label className={labelClass}>Sinónimos / palabras de búsqueda</label>
            <textarea
              className={`${inputClass} min-h-20`}
              value={synonyms}
              onChange={(event) => setSynonyms(event.target.value)}
              placeholder="Ej. pastilla freno delantero, balata"
            />
          </div>
          <div>
            <label className={labelClass}>Ubicación en estante</label>
            <input
              className={inputClass}
              value={shelfLocation}
              onChange={(event) => setShelfLocation(event.target.value)}
              placeholder="A-1"
            />
          </div>
          <div>
            <label className={labelClass}>Costo base USD *</label>
            <input
              className={inputClass}
              type="number"
              min="0"
              step="0.01"
              value={basePrice}
              onChange={(event) => setBasePrice(event.target.value)}
            />
            <p className="mt-1 text-[11px] text-slate-500">
              Precio al cliente (+4%):{" "}
              <strong className="text-teal-700">
                {publicPreview !== null ? formatUsd(publicPreview) : "—"}
              </strong>
            </p>
          </div>
        </div>

        <label className="flex items-center gap-2 text-xs font-semibold text-slate-700">
          <input
            type="checkbox"
            checked={isElectrical}
            onChange={(event) => setIsElectrical(event.target.checked)}
          />
          Es parte eléctrica (aplica exclusión de devolución por defecto)
        </label>
        <label className="flex items-center gap-2 text-xs font-semibold text-slate-700">
          <input
            type="checkbox"
            checked={isActive}
            onChange={(event) => setIsActive(event.target.checked)}
          />
          Listing activo en el catálogo
        </label>
        <label className="flex items-center gap-2 text-xs font-semibold text-slate-700">
          <input
            type="checkbox"
            checked={isPublishedStore}
            onChange={(event) => setIsPublishedStore(event.target.checked)}
          />
          Publicado por la tienda
        </label>

        <p className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-500">
          La publicación en el catálogo público es automática cuando el
          producto está activo, tiene precio y stock disponible. Admin puede
          retirarla como moderación; actualmente está{" "}
          <strong>
            {listing.is_published_admin ? "aprobada" : "pendiente"}
          </strong>
          . El stock físico y las existencias se ajustan desde Inventario o al
          reimportar la plantilla; el stock reservado se respeta siempre.
        </p>
      </div>
    </DialogShell>
  );
}
