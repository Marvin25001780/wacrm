"use client";

// ============================================================
// Portal del cliente — diálogo del agente (bloque 140).
//
// Genera un enlace firmado para que el deudor vea su estado de
// cuenta sin crear usuario. El token se muestra una sola vez: la
// base solo guarda su hash. Aquí también se revoca un enlace.
// ============================================================

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Check,
  Copy,
  ExternalLink,
  Link2,
  Loader2,
  RefreshCw,
  ShieldOff,
} from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { formatDate } from "@/lib/collections/format";
import {
  portalDaysLeft,
  portalLinkState,
  type PortalTokenSummary,
} from "@/lib/collections/portal";
import { cn } from "@/lib/utils";

interface PortalLinkDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  debtorId: string;
  debtorName: string;
}

type TokenRow = PortalTokenSummary & { state: "active" | "revoked" | "expired" };

const STATE_TONE: Record<TokenRow["state"], string> = {
  active: "border-emerald-500/40 bg-emerald-500/10 text-emerald-700",
  revoked: "border-border bg-muted/40 text-muted-foreground",
  expired: "border-amber-500/40 bg-amber-500/10 text-amber-800",
};

const STATE_LABEL: Record<TokenRow["state"], string> = {
  active: "Vigente",
  revoked: "Revocado",
  expired: "Vencido",
};

export function PortalLinkDialog({
  open,
  onOpenChange,
  debtorId,
  debtorName,
}: PortalLinkDialogProps) {
  const [tokens, setTokens] = useState<TokenRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ url: string; expires_at: string } | null>(
    null
  );
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    if (!debtorId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/cobranza/portal/link?debtor_id=${encodeURIComponent(debtorId)}`,
        { cache: "no-store" }
      );
      const json = (await res.json().catch(() => ({}))) as {
        tokens?: TokenRow[];
        error?: string;
      };
      if (!res.ok) {
        setError(json.error ?? "No se pudieron cargar los enlaces.");
        return;
      }
      setTokens(json.tokens ?? []);
    } catch {
      setError("Sin conexión con el servidor.");
    } finally {
      setLoading(false);
    }
  }, [debtorId]);

  useEffect(() => {
    if (!open) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [open, load]);

  function handleOpenChange(next: boolean) {
    if (!next) {
      setCreated(null);
      setCopied(false);
    }
    onOpenChange(next);
  }

  async function create() {
    setCreating(true);
    setError(null);
    try {
      const res = await fetch("/api/cobranza/portal/link", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ debtor_id: debtorId }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        url?: string;
        expires_at?: string;
        error?: string;
      };
      if (!res.ok || !json.url) {
        setError(json.error ?? "No se pudo generar el enlace.");
        return;
      }
      setCreated({ url: json.url, expires_at: json.expires_at ?? "" });
      setCopied(false);
      await load();
    } catch {
      setError("Sin conexión con el servidor.");
    } finally {
      setCreating(false);
    }
  }

  async function revoke(id: string) {
    setRevoking(id);
    try {
      const res = await fetch(
        `/api/cobranza/portal/link?token_id=${encodeURIComponent(id)}`,
        { method: "DELETE" }
      );
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        toast.error(json.error ?? "No se pudo revocar el enlace.");
        return;
      }
      toast.success("Enlace revocado.");
      if (created) setCreated(null);
      await load();
    } catch {
      toast.error("Sin conexión con el servidor.");
    } finally {
      setRevoking(null);
    }
  }

  async function copy() {
    if (!created?.url) return;
    try {
      await navigator.clipboard.writeText(created.url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      toast.error("El navegador no dejó copiar. Selecciona el enlace a mano.");
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Portal del cliente</DialogTitle>
          <DialogDescription>
            Un enlace personal para que {debtorName} vea sus créditos, cuotas y
            pagos sin crear cuenta. No muestra documento, teléfono ni correo.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {error ? (
            <div className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-900">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <p>{error}</p>
            </div>
          ) : null}

          {created ? (
            <div className="space-y-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3">
              <p className="text-xs font-medium text-emerald-800">
                Enlace generado. Cópialo ahora: no se vuelve a mostrar.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  readOnly
                  value={created.url}
                  onFocus={(event) => event.currentTarget.select()}
                  className="h-9 min-w-0 flex-1 font-mono text-xs"
                />
                <Button type="button" size="sm" variant="outline" onClick={copy}>
                  {copied ? (
                    <Check className="mr-1.5 h-4 w-4" />
                  ) : (
                    <Copy className="mr-1.5 h-4 w-4" />
                  )}
                  {copied ? "Copiado" : "Copiar"}
                </Button>
                <a
                  href={created.url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex h-8 items-center rounded-lg border border-border px-3 text-xs font-medium hover:bg-muted"
                >
                  <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
                  Abrir
                </a>
              </div>
              <p className="text-[11px] text-emerald-800/80">
                {created.expires_at
                  ? `Vence el ${formatDate(created.expires_at)} · ${portalDaysLeft(
                      created.expires_at
                    )} días`
                  : "Vigencia de 30 días"}
              </p>
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-muted-foreground">
              Generar uno nuevo no invalida los anteriores; se conservan hasta
              5 vigentes.
            </p>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void load()}
                disabled={loading || creating}
              >
                {loading ? (
                  <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                ) : (
                  <RefreshCw className="mr-1.5 h-4 w-4" />
                )}
                Actualizar
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={() => void create()}
                disabled={creating}
              >
                {creating ? (
                  <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                ) : (
                  <Link2 className="mr-1.5 h-4 w-4" />
                )}
                Generar enlace
              </Button>
            </div>
          </div>

          <div className="rounded-lg border border-border">
            {loading ? (
              <div className="flex items-center justify-center gap-2 py-6 text-xs text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Cargando enlaces…
              </div>
            ) : tokens.length === 0 ? (
              <p className="px-3 py-6 text-center text-xs text-muted-foreground">
                Este deudor todavía no tiene enlaces.
              </p>
            ) : (
              <ul className="divide-y divide-border">
                {tokens.map((token) => {
                  const state = portalLinkState(token);
                  return (
                    <li
                      key={token.id}
                      className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                    >
                      <div className="min-w-0">
                        <p className="text-xs text-foreground">
                          Creado {formatDate(token.created_at)} · vence{" "}
                          {formatDate(token.expires_at)}
                        </p>
                        <p className="text-[11px] text-muted-foreground">
                          {token.last_used_at
                            ? `Último uso ${formatDate(token.last_used_at)} · ${token.use_count} apertura${
                                token.use_count === 1 ? "" : "s"
                              }`
                            : "Sin abrir todavía"}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <span
                          className={cn(
                            "rounded-full border px-2 py-0.5 text-[10px] font-medium",
                            STATE_TONE[state]
                          )}
                        >
                          {STATE_LABEL[state]}
                        </span>
                        {state === "active" ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="h-7 px-2 text-xs text-red-600 hover:text-red-700"
                            onClick={() => void revoke(token.id)}
                            disabled={revoking === token.id}
                          >
                            {revoking === token.id ? (
                              <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <ShieldOff className="mr-1 h-3.5 w-3.5" />
                            )}
                            Revocar
                          </Button>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          <p className="text-[11px] text-muted-foreground">
            El portal es de solo lectura. Para reportar un pago se usa el enlace
            de pago del deudor; si no tiene uno vigente, el portal se lo indica.
          </p>
        </div>
      </DialogContent>
    </Dialog>
  );
}
