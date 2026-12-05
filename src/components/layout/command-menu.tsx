"use client";

// ============================================================
// Buscador global (⌘K / Ctrl+K).
//
// Navega el CRM sin recorrer la barra lateral: aplana los mismos
// elementos que ve el rol activo (navItemsForRole ya aplicó rol y
// módulos), filtra por texto y abre la sección con Enter. No consulta
// datos ni inventa resultados: es un índice de navegación.
// ============================================================

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { CornerDownLeft, Search } from "lucide-react";

import { useAuth } from "@/hooks/use-auth";
import { navItemsForRole, type NavItem } from "@/lib/nav";
import { cn } from "@/lib/utils";

interface CommandEntry {
  href: string;
  label: string;
  icon: NavItem["icon"];
  group?: string;
}

function flattenNav(
  items: NavItem[],
  group: string | undefined,
  out: CommandEntry[],
): CommandEntry[] {
  for (const item of items) {
    // POS vive en otra ventana; el buscador navega dentro del CRM.
    if (!item.newWindow) {
      out.push({
        href: item.href,
        label: item.label,
        icon: item.icon,
        group,
      });
    }
    if (item.children?.length) {
      flattenNav(item.children, item.label, out);
    }
  }
  return out;
}

/** Sin acentos ni mayúsculas: "telefonia" encuentra "Telefonía". */
function normalize(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

export function CommandMenu() {
  const router = useRouter();
  const { accountRole, enabledModules } = useAuth();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  // El servidor no conoce la plataforma; el kbd lleva
  // suppressHydrationWarning para que Mac muestre ⌘ sin parpadeo.
  const [shortcut] = useState(() =>
    typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent)
      ? "⌘K"
      : "Ctrl K",
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen((current) => !current);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const entries = useMemo(() => {
    if (!accountRole) return [];
    const all = flattenNav(
      navItemsForRole(accountRole, enabledModules),
      undefined,
      [],
    );
    // Un grupo y su primer hijo comparten href; conservamos la entrada
    // con grupo, que es la que da contexto en los resultados.
    const byHref = new Map<string, CommandEntry>();
    for (const entry of all) {
      const previous = byHref.get(entry.href);
      if (!previous || (!previous.group && entry.group)) {
        byHref.set(entry.href, entry);
      }
    }
    return [...byHref.values()].sort((a, b) =>
      a.label.localeCompare(b.label, "es"),
    );
  }, [accountRole, enabledModules]);

  const results = useMemo(() => {
    const needle = normalize(query.trim());
    if (!needle) return entries;
    return entries.filter(
      (entry) =>
        normalize(entry.label).includes(needle) ||
        normalize(entry.group ?? "").includes(needle),
    );
  }, [entries, query]);

  // Mantiene la selección dentro de la lista al cambiar la búsqueda.
  const activeIndex = Math.max(
    0,
    Math.min(active, Math.max(results.length - 1, 0)),
  );

  useEffect(() => {
    if (!open || results.length === 0) return;
    document
      .getElementById(`cmd-result-${activeIndex}`)
      ?.scrollIntoView({ block: "nearest" });
  }, [open, activeIndex, results.length]);

  function go(entry: CommandEntry | undefined) {
    if (!entry) return;
    setOpen(false);
    setQuery("");
    router.push(entry.href);
  }

  function handleOpenChange(next: boolean) {
    setOpen(next);
    if (next) {
      setQuery("");
      setActive(0);
    }
  }

  function handleInputKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (results.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive(Math.min(activeIndex + 1, results.length - 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive(Math.max(activeIndex - 1, 0));
    } else if (event.key === "Enter") {
      event.preventDefault();
      go(results[activeIndex]);
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => handleOpenChange(true)}
        aria-label="Buscar en el CRM"
        aria-keyshortcuts="Control+K Meta+K"
        className="hidden h-9 w-52 items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 text-left text-xs text-muted-foreground transition-colors hover:border-input hover:bg-muted hover:text-foreground lg:flex"
      >
        <Search className="size-3.5 shrink-0" aria-hidden />
        <span className="flex-1">Buscar…</span>
        <kbd
          suppressHydrationWarning
          className="rounded border border-border bg-card px-1.5 py-0.5 font-mono text-[10px] leading-none"
        >
          {shortcut}
        </kbd>
      </button>
      <button
        type="button"
        onClick={() => handleOpenChange(true)}
        aria-label="Buscar en el CRM"
        aria-keyshortcuts="Control+K Meta+K"
        className="flex size-9 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground lg:hidden"
      >
        <Search className="size-4" />
      </button>

      <DialogPrimitive.Root open={open} onOpenChange={handleOpenChange}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Backdrop className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[2px] duration-100 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0" />
          <DialogPrimitive.Popup
            aria-label="Buscar en el CRM"
            className="fixed left-1/2 top-[12vh] z-50 w-[min(40rem,calc(100vw-2rem))] -translate-x-1/2 overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-2xl outline-none duration-100 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95"
          >
            <DialogPrimitive.Title className="sr-only">
              Buscar en el CRM
            </DialogPrimitive.Title>
            <DialogPrimitive.Description className="sr-only">
              Escribe para filtrar secciones y pulsa Enter para abrir la
              primera coincidencia.
            </DialogPrimitive.Description>

            <div className="flex items-center gap-2.5 border-b border-border px-4">
              <Search
                className="size-4 shrink-0 text-muted-foreground"
                aria-hidden
              />
              <input
                autoFocus
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setActive(0);
                }}
                onKeyDown={handleInputKeyDown}
                placeholder="Buscar secciones del CRM…"
                aria-label="Buscar secciones del CRM"
                role="combobox"
                aria-expanded="true"
                aria-controls="cmd-results"
                aria-autocomplete="list"
                className="h-12 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
              />
              <kbd className="hidden rounded border border-border bg-card px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground sm:block">
                Esc
              </kbd>
            </div>

            <div
              id="cmd-results"
              role="listbox"
              aria-label="Secciones"
              className="max-h-[min(24rem,52vh)] overflow-y-auto p-1.5"
            >
              {results.length === 0 ? (
                <p className="px-3 py-8 text-center text-sm text-muted-foreground">
                  No hay secciones que coincidan con “{query.trim()}”.
                </p>
              ) : (
                results.map((entry, index) => {
                  const Icon = entry.icon;
                  const selected = index === activeIndex;
                  return (
                    <button
                      key={entry.href}
                      id={`cmd-result-${index}`}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      onMouseEnter={() => setActive(index)}
                      onClick={() => go(entry)}
                      className={cn(
                        "flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left transition-colors",
                        selected
                          ? "bg-primary/10 text-primary"
                          : "text-foreground hover:bg-muted",
                      )}
                    >
                      <Icon className="size-4 shrink-0" aria-hidden />
                      <span className="min-w-0 flex-1 truncate text-sm">
                        {entry.label}
                      </span>
                      {entry.group ? (
                        <span
                          className={cn(
                            "shrink-0 text-[11px]",
                            selected
                              ? "text-primary/70"
                              : "text-muted-foreground",
                          )}
                        >
                          {entry.group}
                        </span>
                      ) : null}
                      {selected ? (
                        <CornerDownLeft
                          className="size-3.5 shrink-0 text-primary/70"
                          aria-hidden
                        />
                      ) : null}
                    </button>
                  );
                })
              )}
            </div>

            <div className="flex items-center justify-between border-t border-border px-4 py-2 text-[11px] text-muted-foreground">
              <span>↑ ↓ para mover · Enter para abrir</span>
              <span className="tabular-nums">
                {results.length}{" "}
                {results.length === 1 ? "sección" : "secciones"}
              </span>
            </div>
          </DialogPrimitive.Popup>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
    </>
  );
}
