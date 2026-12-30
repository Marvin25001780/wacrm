"use client";

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  AlertTriangle,
  Bike,
  MapPin,
  Search,
  SlidersHorizontal,
  Wrench,
  X,
} from "lucide-react";

import { createClient } from "@/lib/supabase/client";

interface Compatibility {
  brand: string;
  model: string | null;
  year_from: number | null;
  year_to: number | null;
}

interface CatalogRow {
  listing_id: string;
  name: string;
  synonyms: string | null;
  sku: string | null;
  is_electrical: boolean;
  price_usd: number | string;
  in_stock: boolean;
  compatibilities: Compatibility[] | null;
}

interface MiMoto {
  brand: string;
  model: string;
  year: string;
}

const MOTO_STORAGE_KEY = "drostig_mi_moto_v1";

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

function uniqueSorted(values: string[]): string[] {
  return Array.from(
    new Set(values.map((value) => value.trim()).filter(Boolean)),
  ).sort((a, b) => a.localeCompare(b, "es"));
}

function compatRangeText(item: Compatibility): string {
  if (item.year_from && item.year_to) {
    return item.year_from === item.year_to
      ? `${item.year_from}`
      : `${item.year_from}–${item.year_to}`;
  }
  if (item.year_from) return `${item.year_from}+`;
  if (item.year_to) return `hasta ${item.year_to}`;
  return "";
}

function compatSummary(list: Compatibility[]): string {
  return list
    .slice(0, 3)
    .map((item) => {
      const model = item.model ? ` ${item.model}` : "";
      const range = compatRangeText(item);
      return `${item.brand}${model}${range ? ` ${range}` : ""}`;
    })
    .join(" / ");
}

export default function DrostigCatalogPage() {
  const [rows, setRows] = useState<CatalogRow[]>([]);
  const [facetRows, setFacetRows] = useState<CatalogRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [brand, setBrand] = useState("");
  const [model, setModel] = useState("");
  const [year, setYear] = useState("");

  const [miMoto, setMiMoto] = useState<MiMoto | null>(null);
  const [motoDraft, setMotoDraft] = useState<MiMoto>({
    brand: "",
    model: "",
    year: "",
  });
  const [motoError, setMotoError] = useState<string | null>(null);
  const requestSeq = useRef(0);

  // Mi Moto queda guardado en el dispositivo (sin cuenta).
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(MOTO_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<MiMoto>;
      const saved: MiMoto = {
        brand: typeof parsed.brand === "string" ? parsed.brand : "",
        model: typeof parsed.model === "string" ? parsed.model : "",
        year:
          typeof parsed.year === "string" || typeof parsed.year === "number"
            ? String(parsed.year)
            : "",
      };
      if (saved.brand || saved.model || saved.year) {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- hidratación de Mi Moto desde localStorage
        setMiMoto(saved);
        setMotoDraft(saved);
        setBrand(saved.brand);
        setModel(saved.model);
        setYear(saved.year);
      }
    } catch {
      // localStorage no disponible o dato corrupto: se ignora.
    }
  }, []);

  // Facetas (marcas/modelos sugeridos) del catálogo publicado.
  useEffect(() => {
    let cancelled = false;
    async function run() {
      const supabase = createClient();
      const { data, error: rpcError } = await supabase.rpc(
        "mkt_public_catalog",
        {
          p_search: null,
          p_brand: null,
          p_model: null,
          p_year: null,
        },
      );
      if (cancelled || rpcError) return;
      setFacetRows((data as CatalogRow[] | null) ?? []);
    }
    void run();
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  // Búsqueda con pequeño retardo para no consultar en cada tecla.
  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(searchInput), 280);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  // Consulta del catálogo público con filtros de compatibilidad.
  useEffect(() => {
    let cancelled = false;
    const seq = ++requestSeq.current;
    const yearNumber = year.trim() === "" ? null : Number(year);

    async function run() {
      setLoading(true);
      const supabase = createClient();
      const { data, error: rpcError } = await supabase.rpc(
        "mkt_public_catalog",
        {
          p_search: search.trim() || null,
          p_brand: brand.trim() || null,
          p_model: model.trim() || null,
          p_year:
            yearNumber !== null && Number.isFinite(yearNumber)
              ? Math.trunc(yearNumber)
              : null,
        },
      );
      if (cancelled || seq !== requestSeq.current) return;
      if (rpcError) {
        setError(rpcError.message);
        setRows([]);
        setLoading(false);
        return;
      }
      setError(null);
      setRows((data as CatalogRow[] | null) ?? []);
      setLoading(false);
    }

    void run();
    return () => {
      cancelled = true;
    };
  }, [search, brand, model, year, reloadKey]);

  const brands = useMemo(
    () =>
      uniqueSorted(
        facetRows.flatMap((row) =>
          (row.compatibilities ?? []).map((item) => item.brand),
        ),
      ),
    [facetRows],
  );

  const models = useMemo(() => {
    const all = facetRows.flatMap((row) => row.compatibilities ?? []);
    const byBrand = brand.trim()
      ? all.filter(
          (item) =>
            item.brand.toLowerCase() === brand.trim().toLowerCase() &&
            Boolean(item.model),
        )
      : all.filter((item) => Boolean(item.model));
    return uniqueSorted(byBrand.map((item) => item.model ?? ""));
  }, [facetRows, brand]);

  const hasFilters =
    search.trim() !== "" ||
    brand.trim() !== "" ||
    model.trim() !== "" ||
    year.trim() !== "";

  function clearFilters() {
    setSearchInput("");
    setSearch("");
    setBrand("");
    setModel("");
    setYear("");
  }

  function applyMiMoto(event: FormEvent) {
    event.preventDefault();
    const clean: MiMoto = {
      brand: motoDraft.brand.trim(),
      model: motoDraft.model.trim(),
      year: motoDraft.year.trim(),
    };
    if (clean.year !== "") {
      const numericYear = Number(clean.year);
      if (
        !Number.isInteger(numericYear) ||
        numericYear < 1950 ||
        numericYear > 2100
      ) {
        setMotoError("Indica un año entre 1950 y 2100.");
        return;
      }
    }
    if (!clean.brand && !clean.model && !clean.year) {
      setMotoError("Elige al menos marca, modelo o año de tu moto.");
      return;
    }
    setMotoError(null);
    setMiMoto(clean);
    setBrand(clean.brand);
    setModel(clean.model);
    setYear(clean.year);
    try {
      window.localStorage.setItem(MOTO_STORAGE_KEY, JSON.stringify(clean));
    } catch {
      // Si el navegador bloquea localStorage, el filtro igual se aplica.
    }
    document
      .getElementById("catalogo")
      ?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function forgetMiMoto() {
    setMiMoto(null);
    setMotoDraft({ brand: "", model: "", year: "" });
    setMotoError(null);
    try {
      window.localStorage.removeItem(MOTO_STORAGE_KEY);
    } catch {
      // nada que limpiar
    }
  }

  function reapplyMiMoto() {
    if (!miMoto) return;
    setBrand(miMoto.brand);
    setModel(miMoto.model);
    setYear(miMoto.year);
    document
      .getElementById("catalogo")
      ?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  return (
    <div className="min-h-screen overflow-x-clip bg-[#f4f0e8] text-[#15191b] [font-family:Inter,system-ui,sans-serif]">
      <header className="border-b border-white/10 bg-[#15191b] text-[#f4f0e8]">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-4 sm:px-6">
          <a
            href="#top"
            className="flex items-center gap-2.5 rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#e2552b]"
          >
            <span className="grid h-9 w-9 place-items-center rounded-lg bg-[#e2552b] text-lg font-black text-[#15191b]">
              D
            </span>
            <span className="text-lg font-black tracking-tight">Drostig</span>
          </a>
          <nav className="flex items-center gap-1 text-sm font-semibold">
            <a
              href="#catalogo"
              className="rounded-lg px-3 py-2 text-[#f4f0e8]/80 transition-colors hover:bg-white/10 hover:text-[#f4f0e8] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#e2552b]"
            >
              Catálogo
            </a>
            <a
              href="#mi-moto"
              className="rounded-lg px-3 py-2 text-[#f4f0e8]/80 transition-colors hover:bg-white/10 hover:text-[#f4f0e8] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#e2552b]"
            >
              Mi moto
            </a>
          </nav>
        </div>
      </header>

      <main id="top">
        <section className="relative overflow-hidden bg-[#15191b] text-[#f4f0e8]">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 opacity-[0.07] [background-image:linear-gradient(to_right,#f4f0e8_1px,transparent_1px),linear-gradient(to_bottom,#f4f0e8_1px,transparent_1px)] [background-size:56px_56px]"
          />
          <div className="relative mx-auto grid max-w-6xl gap-10 px-4 py-12 sm:px-6 sm:py-16 lg:grid-cols-[1.15fr_0.85fr] lg:items-center lg:py-20">
            <div className="min-w-0">
              <div className="inline-flex items-center gap-2 rounded-full border border-white/15 px-3 py-1 text-xs font-semibold text-[#f4f0e8]/80">
                <MapPin className="h-3.5 w-3.5 text-[#e2552b]" aria-hidden="true" />
                Repuestos de moto en Caracas
              </div>
              <h1 className="mt-5 max-w-[14ch] text-[clamp(2.5rem,7vw,4.75rem)] font-black leading-[0.95] tracking-[-0.04em] [overflow-wrap:break-word]">
                La pieza correcta para tu moto.
              </h1>
              <p className="mt-4 max-w-xl text-base leading-relaxed text-[#f4f0e8]/75 sm:text-lg">
                Busca por marca, modelo y año en tiendas de repuestos de Caracas.
              </p>

              <div className="mt-7 max-w-xl">
                <label
                  htmlFor="hero-search"
                  className="mb-2 block text-sm font-semibold text-[#f4f0e8]/80"
                >
                  ¿Qué repuesto necesitas?
                </label>
                <div className="flex items-center gap-2 rounded-2xl border border-white/15 bg-[#f4f0e8] p-1.5 text-[#15191b] focus-within:border-[#e2552b]">
                  <Search
                    className="ml-2 h-5 w-5 shrink-0 text-[#15191b]/50"
                    aria-hidden="true"
                  />
                  <input
                    id="hero-search"
                    value={searchInput}
                    onChange={(event) => setSearchInput(event.target.value)}
                    placeholder="Pastilla de freno, cadena, filtro…"
                    className="min-w-0 flex-1 bg-transparent px-1 py-2.5 text-base font-medium outline-none placeholder:text-[#15191b]/45"
                    autoComplete="off"
                  />
                  {searchInput ? (
                    <button
                      type="button"
                      onClick={() => setSearchInput("")}
                      aria-label="Limpiar búsqueda"
                      className="rounded-lg p-2 text-[#15191b]/60 transition-colors hover:bg-[#15191b]/10 hover:text-[#15191b] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#e2552b]"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  ) : null}
                  <a
                    href="#catalogo"
                    className="hidden shrink-0 rounded-xl bg-[#e2552b] px-4 py-2.5 text-sm font-bold text-[#15191b] transition-colors hover:bg-[#ef6a43] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#f4f0e8] sm:inline-flex"
                  >
                    Ver catálogo
                  </a>
                </div>
              </div>
            </div>

            <section
              id="mi-moto"
              aria-labelledby="mi-moto-title"
              className="scroll-mt-6 rounded-3xl border border-[#15191b]/10 bg-[#f4f0e8] p-5 text-[#15191b] shadow-[0_24px_60px_-30px_rgba(0,0,0,0.6)] sm:p-6"
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2
                    id="mi-moto-title"
                    className="flex items-center gap-2 text-xl font-black tracking-tight"
                  >
                    <Bike className="h-5 w-5 text-[#e2552b]" aria-hidden="true" />
                    Mi moto
                  </h2>
                  <p className="mt-1 text-sm text-[#15191b]/65">
                    Guarda tu moto y filtra solo repuestos compatibles.
                  </p>
                </div>
                {miMoto ? (
                  <button
                    type="button"
                    onClick={forgetMiMoto}
                    className="shrink-0 rounded-lg border border-[#15191b]/15 px-2.5 py-1.5 text-xs font-semibold text-[#15191b]/65 transition-colors hover:bg-[#15191b]/5 hover:text-[#15191b] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#e2552b]"
                  >
                    Borrar
                  </button>
                ) : null}
              </div>

              <form onSubmit={applyMiMoto} className="mt-5 space-y-3">
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="moto-brand"
                      className="mb-1 block text-sm font-semibold"
                    >
                      Marca
                    </label>
                    <input
                      id="moto-brand"
                      list="drostig-brands"
                      value={motoDraft.brand}
                      onChange={(event) =>
                        setMotoDraft((prev) => ({
                          ...prev,
                          brand: event.target.value,
                        }))
                      }
                      placeholder="Honda, Yamaha…"
                      className="w-full rounded-xl border border-[#15191b]/15 bg-white px-3 py-2.5 text-sm outline-none focus:border-[#e2552b]"
                      autoComplete="off"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="moto-model"
                      className="mb-1 block text-sm font-semibold"
                    >
                      Modelo
                    </label>
                    <input
                      id="moto-model"
                      list="drostig-models"
                      value={motoDraft.model}
                      onChange={(event) =>
                        setMotoDraft((prev) => ({
                          ...prev,
                          model: event.target.value,
                        }))
                      }
                      placeholder="CB 150, Bera…"
                      className="w-full rounded-xl border border-[#15191b]/15 bg-white px-3 py-2.5 text-sm outline-none focus:border-[#e2552b]"
                      autoComplete="off"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="moto-year"
                      className="mb-1 block text-sm font-semibold"
                    >
                      Año
                    </label>
                    <input
                      id="moto-year"
                      inputMode="numeric"
                      value={motoDraft.year}
                      onChange={(event) =>
                        setMotoDraft((prev) => ({
                          ...prev,
                          year: event.target.value,
                        }))
                      }
                      placeholder="2020"
                      className="w-full rounded-xl border border-[#15191b]/15 bg-white px-3 py-2.5 text-sm outline-none focus:border-[#e2552b]"
                      autoComplete="off"
                    />
                  </div>
                  <div className="flex items-end">
                    <button
                      type="submit"
                      className="w-full rounded-xl bg-[#15191b] px-4 py-2.5 text-sm font-bold text-[#f4f0e8] transition-colors hover:bg-[#2a3033] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#e2552b]"
                    >
                      Ver repuestos para mi moto
                    </button>
                  </div>
                </div>
                {motoError ? (
                  <p className="text-xs font-semibold text-[#b42318]">
                    {motoError}
                  </p>
                ) : null}
              </form>

              {miMoto ? (
                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#15191b]/10 bg-white px-3 py-2.5 text-xs">
                  <span className="font-semibold text-[#15191b]/75">
                    Guardada:{" "}
                    {[miMoto.brand, miMoto.model, miMoto.year]
                      .filter(Boolean)
                      .join(" ")}
                  </span>
                  <button
                    type="button"
                    onClick={reapplyMiMoto}
                    className="font-bold text-[#c43d16] underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#e2552b]"
                  >
                    Aplicar filtro
                  </button>
                </div>
              ) : null}
            </section>
          </div>
        </section>

        <section
          id="catalogo"
          className="mx-auto max-w-6xl scroll-mt-4 px-4 py-12 sm:px-6 sm:py-16"
        >
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <h2 className="text-3xl font-black tracking-tight sm:text-4xl">
                Catálogo de repuestos
              </h2>
              <p className="mt-1 text-sm text-[#15191b]/65">
                {loading
                  ? "Buscando piezas…"
                  : hasFilters
                    ? `${rows.length} ${rows.length === 1 ? "repuesto encontrado" : "repuestos encontrados"}`
                    : `${rows.length} ${rows.length === 1 ? "repuesto disponible" : "repuestos disponibles"}`}
              </p>
            </div>
            {miMoto ? (
              <button
                type="button"
                onClick={reapplyMiMoto}
                className="inline-flex items-center gap-2 rounded-full border border-[#15191b]/15 bg-white px-3 py-1.5 text-xs font-semibold text-[#15191b]/75 transition-colors hover:border-[#e2552b] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#e2552b]"
              >
                <Bike className="h-3.5 w-3.5 text-[#e2552b]" aria-hidden="true" />
                {[miMoto.brand, miMoto.model, miMoto.year]
                  .filter(Boolean)
                  .join(" ")}
              </button>
            ) : null}
          </div>

          <div className="mt-6 rounded-2xl border border-[#15191b]/10 bg-white p-4">
            <div className="flex items-center gap-2 text-sm font-bold">
              <SlidersHorizontal
                className="h-4 w-4 text-[#e2552b]"
                aria-hidden="true"
              />
              Filtrar por compatibilidad
            </div>
            <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <label
                  htmlFor="filter-search"
                  className="mb-1 block text-sm font-semibold text-[#15191b]/70"
                >
                  Pieza o código
                </label>
                <div className="flex items-center gap-2 rounded-xl border border-[#15191b]/15 px-3 focus-within:border-[#e2552b]">
                  <Search
                    className="h-4 w-4 shrink-0 text-[#15191b]/40"
                    aria-hidden="true"
                  />
                  <input
                    id="filter-search"
                    value={searchInput}
                    onChange={(event) => setSearchInput(event.target.value)}
                    placeholder="Buscar repuesto"
                    className="min-w-0 flex-1 bg-transparent py-2.5 text-sm outline-none"
                    autoComplete="off"
                  />
                </div>
              </div>
              <div>
                <label
                  htmlFor="filter-brand"
                  className="mb-1 block text-sm font-semibold text-[#15191b]/70"
                >
                  Marca de moto
                </label>
                <input
                  id="filter-brand"
                  list="drostig-brands"
                  value={brand}
                  onChange={(event) => setBrand(event.target.value)}
                  placeholder="Todas"
                  className="w-full rounded-xl border border-[#15191b]/15 px-3 py-2.5 text-sm outline-none focus:border-[#e2552b]"
                  autoComplete="off"
                />
              </div>
              <div>
                <label
                  htmlFor="filter-model"
                  className="mb-1 block text-sm font-semibold text-[#15191b]/70"
                >
                  Modelo
                </label>
                <input
                  id="filter-model"
                  list="drostig-models"
                  value={model}
                  onChange={(event) => setModel(event.target.value)}
                  placeholder="Todos"
                  className="w-full rounded-xl border border-[#15191b]/15 px-3 py-2.5 text-sm outline-none focus:border-[#e2552b]"
                  autoComplete="off"
                />
              </div>
              <div>
                <label
                  htmlFor="filter-year"
                  className="mb-1 block text-sm font-semibold text-[#15191b]/70"
                >
                  Año
                </label>
                <div className="flex gap-2">
                  <input
                    id="filter-year"
                    inputMode="numeric"
                    value={year}
                    onChange={(event) => setYear(event.target.value)}
                    placeholder="Cualquiera"
                    className="min-w-0 flex-1 rounded-xl border border-[#15191b]/15 px-3 py-2.5 text-sm outline-none focus:border-[#e2552b]"
                    autoComplete="off"
                  />
                  {hasFilters ? (
                    <button
                      type="button"
                      onClick={clearFilters}
                      className="shrink-0 rounded-xl border border-[#15191b]/15 px-3 py-2.5 text-xs font-bold text-[#15191b]/70 transition-colors hover:bg-[#15191b]/5 hover:text-[#15191b] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#e2552b]"
                    >
                      Limpiar
                    </button>
                  ) : null}
                </div>
              </div>
            </div>
          </div>

          <datalist id="drostig-brands">
            {brands.map((item) => (
              <option key={item} value={item} />
            ))}
          </datalist>
          <datalist id="drostig-models">
            {models.map((item) => (
              <option key={item} value={item} />
            ))}
          </datalist>

          {error ? (
            <div className="mt-8 flex flex-col items-start gap-3 rounded-2xl border border-[#b42318]/25 bg-[#fef3f2] p-5 text-sm text-[#912018] sm:flex-row sm:items-center sm:justify-between">
              <span className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                No pudimos cargar el catálogo. {error}
              </span>
              <button
                type="button"
                onClick={() => setReloadKey((value) => value + 1)}
                className="rounded-xl border border-[#912018]/25 bg-white px-3.5 py-2 text-xs font-bold text-[#912018] transition-colors hover:bg-[#fef3f2] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#e2552b]"
              >
                Reintentar
              </button>
            </div>
          ) : null}

          {loading ? (
            <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {[0, 1, 2, 3, 4, 5].map((item) => (
                <div
                  key={item}
                  className="h-52 rounded-2xl border border-[#15191b]/10 bg-white p-5 motion-safe:animate-pulse"
                >
                  <div className="h-4 w-24 rounded bg-[#15191b]/10" />
                  <div className="mt-4 h-6 w-3/4 rounded bg-[#15191b]/10" />
                  <div className="mt-8 h-7 w-24 rounded bg-[#15191b]/10" />
                </div>
              ))}
            </div>
          ) : !error && rows.length === 0 ? (
            <div className="mt-8 flex flex-col items-center justify-center rounded-3xl border border-dashed border-[#15191b]/20 bg-white/60 px-6 py-14 text-center">
              <span className="grid h-12 w-12 place-items-center rounded-2xl bg-[#e2552b]/10 text-[#e2552b]">
                <Wrench className="h-6 w-6" aria-hidden="true" />
              </span>
              <h3 className="mt-4 text-lg font-extrabold">
                {hasFilters
                  ? "No encontramos repuestos con esos filtros."
                  : "Aún no hay repuestos publicados."}
              </h3>
              <p className="mt-1 max-w-md text-sm text-[#15191b]/60">
                {hasFilters
                  ? "Prueba con otro modelo, año o término de búsqueda."
                  : "Estamos cargando el catálogo de tiendas de Caracas."}
              </p>
              {hasFilters ? (
                <button
                  type="button"
                  onClick={clearFilters}
                  className="mt-5 rounded-xl bg-[#15191b] px-4 py-2.5 text-sm font-bold text-[#f4f0e8] transition-colors hover:bg-[#2a3033] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#e2552b]"
                >
                  Limpiar filtros
                </button>
              ) : null}
            </div>
          ) : (
            <ul className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {rows.map((row) => {
                const compatibility = row.compatibilities ?? [];
                return (
                  <li
                    key={row.listing_id}
                    className="flex flex-col rounded-2xl border border-[#15191b]/10 bg-white p-5 transition-colors hover:border-[#15191b]/35"
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      {compatibility.slice(0, 2).map((item, index) => (
                        <span
                          key={`${row.listing_id}-compat-${index}`}
                          className="rounded-full bg-[#f4f0e8] px-2.5 py-1 text-xs font-semibold text-[#15191b]/75"
                        >
                          {item.brand}
                          {item.model ? ` ${item.model}` : ""}
                          {compatRangeText(item)
                            ? ` ${compatRangeText(item)}`
                            : ""}
                        </span>
                      ))}
                      {compatibility.length > 2 ? (
                        <span
                          className="rounded-full bg-[#f4f0e8] px-2.5 py-1 text-xs font-semibold text-[#15191b]/60"
                          title={compatSummary(compatibility)}
                        >
                          +{compatibility.length - 2}
                        </span>
                      ) : null}
                      {row.is_electrical ? (
                        <span className="rounded-full border border-[#e2552b]/30 bg-[#e2552b]/10 px-2.5 py-1 text-xs font-bold text-[#b53a15]">
                          Eléctrica
                        </span>
                      ) : null}
                    </div>

                    <h3 className="mt-3 text-lg font-extrabold leading-snug tracking-tight [overflow-wrap:break-word]">
                      {row.name}
                    </h3>
                    {row.synonyms ? (
                      <p className="mt-1 line-clamp-2 text-sm text-[#15191b]/55">
                        {row.synonyms}
                      </p>
                    ) : null}

                    <div className="mt-auto flex items-end justify-between gap-3 pt-5">
                      <div>
                        <p className="text-2xl font-black tracking-tight">
                          {formatUsd(row.price_usd)}
                        </p>
                        <p className="mt-0.5 text-xs text-[#15191b]/50">
                          {row.sku ? `Código ${row.sku}` : "Código no disponible"}
                        </p>
                      </div>
                      <span className="rounded-full border border-[#1f7a4d]/25 bg-[#1f7a4d]/10 px-2.5 py-1 text-xs font-bold text-[#155f3a]">
                        Disponible
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </main>

      <footer className="border-t border-white/10 bg-[#15191b] text-[#f4f0e8]/70">
        <div className="mx-auto flex max-w-6xl flex-col gap-3 px-4 py-8 text-sm sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <div className="flex items-center gap-2.5">
            <span className="grid h-8 w-8 place-items-center rounded-lg bg-[#e2552b] text-base font-black text-[#15191b]">
              D
            </span>
            <span className="font-bold text-[#f4f0e8]">Drostig</span>
            <span className="text-[#f4f0e8]/40">/</span>
            <span>Repuestos de moto</span>
          </div>
          <div className="flex items-center gap-1.5 text-xs">
            <MapPin className="h-3.5 w-3.5 text-[#e2552b]" aria-hidden="true" />
            Caracas, Venezuela
          </div>
        </div>
      </footer>
    </div>
  );
}
