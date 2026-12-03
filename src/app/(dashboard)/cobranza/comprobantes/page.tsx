"use client";

// ============================================================
// /cobranza/comprobantes — enlaces de pago y revisión de comprobantes.
//
// Tres paneles en orden de uso diario:
//   1. Revisar comprobantes (aprobar aplica el pago a la cartera).
//   2. Generar un enlace para un deudor con saldo.
//   3. Datos bancarios que verá el deudor en la página pública.
//
// Aprobar usa `collection_receipt_review` (migración 135): el pago
// entra por los triggers existentes de la cartera. La UI nunca calcula
// saldos por su cuenta; los pide a la base.
// ============================================================

import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Landmark,
  Link2,
  Loader2,
  Paperclip,
  Receipt,
  RefreshCw,
  Save,
  ScanLine,
  Search,
  ShieldCheck,
  Sparkles,
  Undo2,
  X,
} from "lucide-react";

import { Panel } from "@/components/metrics/panel";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useCan } from "@/hooks/use-can";
import { VoidReasonDialog } from "@/components/collections/void-reason-dialog";
import { formatDate, formatUsd } from "@/lib/collections/format";
import {
  moneyPrimaryLabel,
  moneySecondaryLabel,
} from "@/lib/collections/exchange";
import {
  DEFAULT_PAYMENT_SETTINGS,
  ocrConfidenceLabel,
  receiptCaptureSourceLabel,
  receiptStatusLabel,
  type CollectionReceipt,
  type PaymentSettings,
  type ReceiptStatus,
} from "@/lib/collections/payment-links-shared";

interface CaptureStatus {
  configured: boolean;
  provider: string | null;
  provider_label: string | null;
  vision_supported: boolean;
}

interface SettingsPayload {
  settings: PaymentSettings;
  persisted: boolean;
  migration_pending: boolean;
  site_url_configured: boolean;
  capture?: CaptureStatus;
}

interface ReceiptsPayload {
  receipts: CollectionReceipt[];
  counts: Record<ReceiptStatus, number>;
  migration_pending: boolean;
}

interface DebtorResult {
  id: string;
  name: string;
  phone_primary: string | null;
  status: string;
  balance: number;
}

interface GeneratedLink {
  debtor: { id: string; name: string; balance: number };
  link: {
    token: string;
    url: string;
    amount: number | null;
    expires_at: string;
    created: boolean;
  };
}

interface OpenInstallment {
  id: string;
  number: number;
  due_date: string;
  total: number;
  paid_amount: number;
}

const selectClass =
  "h-9 w-full rounded-lg border border-border bg-muted px-2.5 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50";

const STATUS_TABS: Array<{ value: ReceiptStatus | "all"; label: string }> = [
  { value: "pending", label: "Pendientes" },
  { value: "approved", label: "Aprobados" },
  { value: "rejected", label: "Rechazados" },
  { value: "voided", label: "Anulados" },
  { value: "all", label: "Todos" },
];

function statusTone(status: ReceiptStatus): string {
  switch (status) {
    case "pending":
      return "border-amber-500/40 bg-amber-500/10 text-amber-300";
    case "approved":
      return "border-emerald-500/40 bg-emerald-500/10 text-emerald-300";
    case "rejected":
      return "border-red-500/40 bg-red-500/10 text-red-300";
    case "voided":
      return "border-border bg-muted text-muted-foreground";
  }
}

function balanceOf(rows: OpenInstallment[]): number {
  return rows.reduce(
    (sum, row) => sum + Math.max(0, row.total - row.paid_amount),
    0,
  );
}

export default function ComprobantesPage() {
  const supabase = createClient();
  const { accountId } = useAuth();
  const canEdit = useCan("edit-settings");

  // --- Configuración de pago -------------------------------------------
  const [settings, setSettings] = useState<PaymentSettings | null>(null);
  const [settingsMeta, setSettingsMeta] = useState<{
    migration_pending: boolean;
    site_url_configured: boolean;
  }>({ migration_pending: false, site_url_configured: false });
  const [capture, setCapture] = useState<CaptureStatus | null>(null);
  const [settingsLoading, setSettingsLoading] = useState(true);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);

  // --- Comprobantes ----------------------------------------------------
  const [status, setStatus] = useState<ReceiptStatus | "all">("pending");
  const [receipts, setReceipts] = useState<CollectionReceipt[]>([]);
  const [counts, setCounts] = useState<Record<ReceiptStatus, number>>({
    pending: 0,
    approved: 0,
    rejected: 0,
    voided: 0,
  });
  const [receiptsLoading, setReceiptsLoading] = useState(true);
  const [receiptsMigrationPending, setReceiptsMigrationPending] =
    useState(false);

  // --- Revisión --------------------------------------------------------
  const [reviewing, setReviewing] = useState<CollectionReceipt | null>(null);
  const [voidingReceipt, setVoidingReceipt] =
    useState<CollectionReceipt | null>(null);
  const [reviewNotes, setReviewNotes] = useState("");
  const [reviewInstallment, setReviewInstallment] = useState("");
  const [reviewAmount, setReviewAmount] = useState("");
  const [reviewReference, setReviewReference] = useState("");
  const [reviewBank, setReviewBank] = useState("");
  const [reviewPaidAt, setReviewPaidAt] = useState("");
  const [reviewInstallments, setReviewInstallments] = useState<
    OpenInstallment[]
  >([]);
  const [reviewLoading, setReviewLoading] = useState(false);
  const [reviewingBusy, setReviewingBusy] = useState(false);

  // --- Generador de enlaces -------------------------------------------
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<DebtorResult[] | null>(null);
  const [generatingId, setGeneratingId] = useState<string | null>(null);
  const [generated, setGenerated] = useState<GeneratedLink | null>(null);
  const [copied, setCopied] = useState(false);

  const loadSettings = useCallback(async () => {
    setSettingsLoading(true);
    setSettingsError(null);
    // Sin límite, una petición colgada deja los dos paneles en
    // "Cargando…" para siempre. A los 15 s se corta y se ofrece reintentar.
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 15_000);
    try {
      const res = await fetch("/api/cobranza/configuracion-pagos", {
        cache: "no-store",
        signal: controller.signal,
      });
      const json = (await res.json()) as SettingsPayload & { error?: string };
      if (!res.ok) throw new Error(json.error ?? "No se pudo cargar.");
      setSettings(json.settings);
      setSettingsMeta({
        migration_pending: json.migration_pending,
        site_url_configured: json.site_url_configured,
      });
      setCapture(json.capture ?? null);
    } catch (err) {
      const message =
        err instanceof DOMException && err.name === "AbortError"
          ? "El servidor tardó demasiado en responder. Reintenta en unos segundos."
          : err instanceof Error
            ? err.message
            : "No se pudo cargar.";
      setSettingsError(message);
      toast.error(message);
    } finally {
      window.clearTimeout(timer);
      setSettingsLoading(false);
    }
  }, []);

  const loadReceipts = useCallback(
    async (nextStatus: ReceiptStatus | "all" = status) => {
      setReceiptsLoading(true);
      try {
        const res = await fetch(
          `/api/cobranza/comprobantes?status=${encodeURIComponent(nextStatus)}`,
          { cache: "no-store" },
        );
        const json = (await res.json()) as ReceiptsPayload & { error?: string };
        if (!res.ok) throw new Error(json.error ?? "No se pudo cargar.");
        setReceipts(json.receipts);
        setCounts(json.counts);
        setReceiptsMigrationPending(json.migration_pending);
      } catch (err) {
        toast.error(
          err instanceof Error ? err.message : "No se pudieron cargar.",
        );
      } finally {
        setReceiptsLoading(false);
      }
    },
    [status],
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadSettings();
  }, [loadSettings, accountId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadReceipts(status);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, accountId]);

  function updateSettings(patch: Partial<PaymentSettings>) {
    setSettings((current) => (current ? { ...current, ...patch } : current));
  }

  async function saveSettings() {
    if (!settings) return;
    setSavingSettings(true);
    try {
      const res = await fetch("/api/cobranza/configuracion-pagos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(settings),
      });
      const json = (await res.json()) as SettingsPayload & { error?: string };
      if (!res.ok || !json.settings) {
        toast.error(json.error ?? "No se pudo guardar.");
        return;
      }
      setSettings(json.settings);
      toast.success("Datos de pago guardados.");
    } finally {
      setSavingSettings(false);
    }
  }

  async function searchDebtors(event?: React.FormEvent) {
    event?.preventDefault();
    if (!accountId) return;
    const term = query.trim();
    if (term.length < 2) {
      toast.error("Escribe al menos dos letras del nombre.");
      return;
    }
    setSearching(true);
    setGenerated(null);
    try {
      const { data: debtors, error } = await supabase
        .from("collection_debtors")
        .select("id, name, phone_primary, status")
        .eq("account_id", accountId)
        .ilike("name", `%${term}%`)
        .not("status", "in", "(pagado,ilocalizable,juridico)")
        .order("name", { ascending: true })
        .limit(20);
      if (error) throw new Error(error.message);

      const rows = debtors ?? [];
      const ids = rows.map((row) => row.id as string);
      const balances = new Map<string, number>();
      if (ids.length > 0) {
        const { data: installments, error: instError } = await supabase
          .from("collection_installments")
          .select("debtor_id, total, paid_amount")
          .eq("account_id", accountId)
          .in("debtor_id", ids)
          .in("status", ["pending", "partial"]);
        if (instError) throw new Error(instError.message);
        for (const row of installments ?? []) {
          const key = row.debtor_id as string;
          const value =
            Math.max(
              0,
              Number(row.total ?? 0) - Number(row.paid_amount ?? 0),
            ) || 0;
          balances.set(key, (balances.get(key) ?? 0) + value);
        }
      }

      setResults(
        rows.map((row) => ({
          id: row.id as string,
          name: (row.name as string) ?? "Deudor",
          phone_primary: (row.phone_primary as string | null) ?? null,
          status: (row.status as string) ?? "nuevo",
          balance: balances.get(row.id as string) ?? 0,
        })),
      );
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "No se pudo buscar deudores.",
      );
    } finally {
      setSearching(false);
    }
  }

  async function generateLink(debtor: DebtorResult) {
    setGeneratingId(debtor.id);
    setGenerated(null);
    try {
      const res = await fetch("/api/cobranza/enlaces-pago", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ debtor_id: debtor.id }),
      });
      const json = (await res.json()) as GeneratedLink & { error?: string };
      if (!res.ok) {
        toast.error(json.error ?? "No se pudo generar el enlace.");
        return;
      }
      setGenerated(json);
      toast.success(
        json.link.created ? "Enlace creado." : "Enlace activo reutilizado.",
      );
    } finally {
      setGeneratingId(null);
    }
  }

  async function copyLink() {
    if (!generated) return;
    try {
      await navigator.clipboard.writeText(generated.link.url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      toast.error("El navegador no permitió copiar. Selecciona la URL.");
    }
  }

  async function openReview(receipt: CollectionReceipt) {
    setReviewing(receipt);
    setReviewNotes("");
    setReviewInstallment("");
    setReviewAmount(String(Number(receipt.amount) || ""));
    setReviewReference(receipt.reference ?? "");
    setReviewBank(receipt.bank ?? "");
    setReviewPaidAt(receipt.paid_at ? receipt.paid_at.slice(0, 10) : "");
    setReviewInstallments([]);
    setReviewLoading(true);
    try {
      const { data, error } = await supabase
        .from("collection_installments")
        .select("id, number, due_date, total, paid_amount")
        .eq("account_id", receipt.account_id)
        .eq("debtor_id", receipt.debtor_id)
        .in("status", ["pending", "partial"])
        .order("due_date", { ascending: true })
        .order("number", { ascending: true });
      if (error) throw new Error(error.message);
      setReviewInstallments(
        ((data ?? []) as Array<Record<string, unknown>>).map((row) => ({
          id: row.id as string,
          number: Number(row.number) || 0,
          due_date: row.due_date as string,
          total: Number(row.total) || 0,
          paid_amount: Number(row.paid_amount) || 0,
        })),
      );
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "No se pudieron leer las cuotas.",
      );
    } finally {
      setReviewLoading(false);
    }
  }

  async function review(decision: "approve" | "reject") {
    if (!reviewing) return;
    const isVes = reviewing.currency === "VES";
    const correctedAmount = Number(reviewAmount);
    const amountToApply = isVes
      ? Number(reviewing.amount)
      : Number.isFinite(correctedAmount) && correctedAmount > 0
        ? correctedAmount
        : Number(reviewing.amount);

    if (decision === "approve") {
      const where = reviewInstallment
        ? "la cuota seleccionada"
        : "las cuotas abiertas, de la más antigua a la más nueva";
      if (
        !window.confirm(
          `Se aplicará ${formatUsd(amountToApply)} a ${where} de ${reviewing.debtor_name ?? "el deudor"}. Se guardará el rastro para poder anularlo con motivo. ¿Continuar?`,
        )
      ) {
        return;
      }
    }

    setReviewingBusy(true);
    try {
      const res = await fetch(
        `/api/cobranza/comprobantes/${reviewing.id}/review`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            decision,
            installment_id: reviewInstallment || undefined,
            notes: reviewNotes.trim() || undefined,
            ...(decision === "approve"
              ? {
                  // En bolívares el monto y la tasa los fijó el
                  // servidor al recibir el comprobante: no se editan.
                  ...(isVes
                    ? {}
                    : { amount: amountToApply, paid_at: reviewPaidAt || undefined }),
                  reference: reviewReference.trim() || undefined,
                  bank: reviewBank.trim() || undefined,
                }
              : {}),
          }),
        },
      );
      const json = (await res.json()) as {
        receipt?: CollectionReceipt;
        error?: string;
      };
      if (!res.ok || !json.receipt) {
        toast.error(json.error ?? "No se pudo revisar el comprobante.");
        return;
      }
      toast.success(
        decision === "approve" ? "Pago aplicado a la cartera." : "Comprobante rechazado.",
      );
      setReviewing(null);
      await loadReceipts(status);
    } finally {
      setReviewingBusy(false);
    }
  }

  async function voidReceipt(reason: string) {
    if (!voidingReceipt) return;
    const res = await fetch(
      `/api/cobranza/comprobantes/${voidingReceipt.id}/void`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason }),
      },
    );
    const json = (await res.json()) as {
      result?: { payments_deleted?: number };
      error?: string;
    };
    if (!res.ok) {
      throw new Error(json.error ?? "No se pudo anular el comprobante.");
    }
    toast.success(
      `Comprobante anulado. Se revirtieron ${json.result?.payments_deleted ?? 0} pago(s).`,
    );
    setVoidingReceipt(null);
    await loadReceipts(status);
  }

  const tabCount = useCallback(
    (value: ReceiptStatus | "all") =>
      value === "all"
        ? counts.pending + counts.approved + counts.rejected + counts.voided
        : counts[value],
    [counts],
  );

  const selectedBalance = useMemo(
    () => balanceOf(reviewInstallments),
    [reviewInstallments],
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-foreground">
            Enlaces de pago y comprobantes
          </h1>
          <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
            Comparte un enlace con el saldo real del deudor, recibe su
            comprobante y apruébalo para que entre a la cartera.
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            void loadSettings();
            void loadReceipts(status);
          }}
        >
          <RefreshCw className="mr-2 h-4 w-4" />
          Actualizar
        </Button>
      </div>

      {/* 1. Comprobantes ------------------------------------------------- */}
      <Panel
        title={
          <span className="inline-flex items-center gap-2">
            <Receipt className="h-4 w-4 text-primary" />
            Revisar comprobantes
          </span>
        }
        subtitle="Aprobar aplica el pago a las cuotas abiertas del deudor"
        actions={
          <div className="flex flex-wrap items-center gap-1.5">
            {STATUS_TABS.map((tab) => (
              <button
                key={tab.value}
                type="button"
                onClick={() => setStatus(tab.value)}
                className={`rounded-full border px-3 py-1 text-xs transition-colors ${
                  status === tab.value
                    ? "border-primary/50 bg-primary/15 text-foreground"
                    : "border-border bg-muted text-muted-foreground hover:text-foreground"
                }`}
              >
                {tab.label}
                <span className="ml-1.5 text-[10px] opacity-70">
                  {tabCount(tab.value)}
                </span>
              </button>
            ))}
          </div>
        }
      >
        {receiptsMigrationPending ? (
          <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-200">
            Falta aplicar la migración 135. Ejecuta{" "}
            <span className="font-mono">PROD_UPDATE_135.sql</span> en Supabase y
            recarga.
          </div>
        ) : receiptsLoading ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            Cargando comprobantes…
          </div>
        ) : receipts.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {status === "pending"
              ? "No hay comprobantes pendientes. Los que reporten los deudores desde su enlace aparecerán aquí."
              : "No hay comprobantes en esta bandeja."}
          </p>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-border">
            <table className="w-full min-w-[820px] text-sm">
              <thead className="bg-muted/60 text-xs text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 text-left font-medium">Reportado</th>
                  <th className="px-3 py-2 text-left font-medium">Deudor</th>
                  <th className="px-3 py-2 text-right font-medium">Monto</th>
                  <th className="px-3 py-2 text-left font-medium">Referencia</th>
                  <th className="px-3 py-2 text-left font-medium">Banco</th>
                  <th className="px-3 py-2 text-left font-medium">Pago</th>
                  <th className="px-3 py-2 text-left font-medium">Origen</th>
                  <th className="px-3 py-2 text-left font-medium">Estado</th>
                  <th className="px-3 py-2 text-right font-medium">Acción</th>
                </tr>
              </thead>
              <tbody>
                {receipts.map((receipt) => (
                  <tr key={receipt.id} className="border-t border-border">
                    <td className="px-3 py-2 text-muted-foreground">
                      {formatDate(receipt.created_at)}
                    </td>
                    <td className="px-3 py-2 text-foreground">
                      {receipt.debtor_name ?? "Deudor"}
                    </td>
                    <td className="px-3 py-2 text-right text-foreground">
                      <span className="block">{moneyPrimaryLabel(receipt)}</span>
                      {moneySecondaryLabel(receipt) ? (
                        <span className="block text-[10px] text-muted-foreground">
                          {moneySecondaryLabel(receipt)}
                        </span>
                      ) : null}
                    </td>
                    <td className="px-3 py-2 font-mono text-xs text-muted-foreground">
                      {receipt.reference ?? "—"}
                    </td>
                    <td className="px-3 py-2 text-muted-foreground">
                      {receipt.bank ?? "—"}
                    </td>
                    <td className="px-3 py-2 text-muted-foreground">
                      {formatDate(receipt.paid_at)}
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                        <span>
                          {receiptCaptureSourceLabel(receipt.capture_source)}
                        </span>
                        {receipt.capture_source === "ocr" &&
                        ocrConfidenceLabel(receipt.ocr_confidence) ? (
                          <span className="text-[10px] text-muted-foreground/80">
                            {ocrConfidenceLabel(receipt.ocr_confidence)}
                          </span>
                        ) : null}
                        {receipt.file_signed_url ? (
                          <a
                            href={receipt.file_signed_url}
                            target="_blank"
                            rel="noreferrer noopener"
                            className="text-primary hover:text-primary/80"
                            title="Ver comprobante"
                          >
                            <Paperclip className="h-3.5 w-3.5" />
                          </a>
                        ) : null}
                      </div>
                    </td>
                    <td className="px-3 py-2">
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[11px] ${statusTone(receipt.status)}`}
                      >
                        {receiptStatusLabel(receipt.status)}
                      </span>
                      {receipt.status === "voided" ? (
                        <span
                          className="mt-1 block max-w-[220px] truncate text-[10px] text-muted-foreground"
                          title={receipt.void_reason ?? undefined}
                        >
                          {receipt.void_reason ?? "sin motivo registrado"}
                        </span>
                      ) : null}
                    </td>
                    <td className="px-3 py-2 text-right">
                      {receipt.status === "pending" ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => void openReview(receipt)}
                        >
                          Revisar
                        </Button>
                      ) : receipt.status === "approved" && canEdit ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => setVoidingReceipt(receipt)}
                        >
                          <Undo2 className="mr-1.5 h-3.5 w-3.5" />
                          Anular
                        </Button>
                      ) : (
                        <span className="text-xs text-muted-foreground">
                          {receipt.status === "voided"
                            ? receipt.voided_at
                              ? `Anulado ${formatDate(receipt.voided_at)}`
                              : "Anulado"
                            : receipt.reviewed_at
                              ? formatDate(receipt.reviewed_at)
                              : "—"}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {reviewing ? (
          <div className="mt-4 rounded-xl border border-primary/40 bg-primary/5 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="inline-flex items-center gap-2 text-sm font-semibold text-foreground">
                  <ShieldCheck className="h-4 w-4 text-primary" />
                  Revisar comprobante de {reviewing.debtor_name ?? "deudor"}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {receiptCaptureSourceLabel(reviewing.capture_source)}
                  {reviewing.capture_source === "ocr" &&
                  ocrConfidenceLabel(reviewing.ocr_confidence)
                    ? ` · confianza ${ocrConfidenceLabel(reviewing.ocr_confidence)}`
                    : ""}
                  {" · "}
                  {formatUsd(Number(reviewing.amount))} · Ref.{" "}
                  <span className="font-mono">{reviewing.reference ?? "—"}</span>{" "}
                  · {formatDate(reviewing.paid_at)}
                  {reviewing.notes ? ` · “${reviewing.notes}”` : ""}
                </p>
                {moneySecondaryLabel(reviewing) ? (
                  <p className="mt-1 text-xs text-amber-300">
                    El deudor pagó {moneyPrimaryLabel(reviewing)} ·{" "}
                    {moneySecondaryLabel(reviewing)}. Se aplicará el equivalente
                    en dólares a la cartera.
                  </p>
                ) : null}
                {reviewing.file_signed_url ? (
                  <a
                    href={reviewing.file_signed_url}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="mt-2 inline-flex items-center gap-1.5 text-xs text-primary hover:text-primary/80"
                  >
                    <Paperclip className="h-3.5 w-3.5" />
                    Ver imagen del comprobante
                  </a>
                ) : null}
              </div>
              <button
                type="button"
                onClick={() => setReviewing(null)}
                className="rounded p-1 text-muted-foreground hover:text-foreground"
                aria-label="Cerrar revisión"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div className="space-y-2">
                <Label className="text-muted-foreground">
                  {reviewing.currency === "VES"
                    ? "Equivalente aplicado (USD)"
                    : "Monto (USD)"}
                </Label>
                <Input
                  type="number"
                  min="0.01"
                  step="0.01"
                  value={
                    reviewing.currency === "VES"
                      ? String(Number(reviewing.amount) || 0)
                      : reviewAmount
                  }
                  onChange={(event) => setReviewAmount(event.target.value)}
                  disabled={reviewingBusy || reviewing.currency === "VES"}
                />
              </div>
              <div className="space-y-2">
                <Label className="text-muted-foreground">Referencia</Label>
                <Input
                  value={reviewReference}
                  onChange={(event) => setReviewReference(event.target.value)}
                  placeholder="Número de operación"
                  maxLength={80}
                  disabled={reviewingBusy}
                />
              </div>
              <div className="space-y-2">
                <Label className="text-muted-foreground">Banco</Label>
                <Input
                  value={reviewBank}
                  onChange={(event) => setReviewBank(event.target.value)}
                  placeholder="Banco emisor"
                  maxLength={120}
                  disabled={reviewingBusy}
                />
              </div>
              <div className="space-y-2">
                <Label className="text-muted-foreground">Fecha del pago</Label>
                <Input
                  type="date"
                  value={reviewPaidAt}
                  onChange={(event) => setReviewPaidAt(event.target.value)}
                  disabled={reviewingBusy || reviewing.currency === "VES"}
                />
              </div>
            </div>
            <p className="mt-1 text-[11px] text-muted-foreground">
              {reviewing.currency === "VES"
                ? "Comprobante en bolívares: el equivalente en USD y la tasa los calculó el servidor. Si el monto o la fecha están mal, recházalo y pide que lo reenvíen."
                : "Corrige lo que el OCR haya leído mal antes de aprobar. El monto siempre se aplica en USD."}
            </p>

            <div className="mt-4 grid gap-4 lg:grid-cols-2">
              <div className="space-y-2">
                <Label className="text-muted-foreground">
                  Aplicar a una cuota concreta (opcional)
                </Label>
                <select
                  className={selectClass}
                  value={reviewInstallment}
                  onChange={(event) => setReviewInstallment(event.target.value)}
                  disabled={reviewLoading || reviewingBusy}
                >
                  <option value="">
                    Reparto automático (más antigua primero)
                  </option>
                  {reviewInstallments.map((installment) => (
                    <option key={installment.id} value={installment.id}>
                      Cuota #{installment.number} · vence{" "}
                      {formatDate(installment.due_date)} ·{" "}
                      {formatUsd(
                        Math.max(
                          0,
                          installment.total - installment.paid_amount,
                        ),
                      )}
                    </option>
                  ))}
                </select>
                <p className="text-[11px] text-muted-foreground">
                  Saldo abierto del deudor: {formatUsd(selectedBalance)}
                  {reviewLoading ? " · cargando cuotas…" : ""}
                </p>
              </div>
              <div className="space-y-2">
                <Label className="text-muted-foreground">
                  Nota de revisión (opcional)
                </Label>
                <Textarea
                  rows={2}
                  value={reviewNotes}
                  onChange={(event) => setReviewNotes(event.target.value)}
                  placeholder="Ej. verificado contra el estado de cuenta"
                  maxLength={2000}
                  disabled={reviewingBusy}
                />
              </div>
            </div>

            <div className="mt-4 flex flex-wrap gap-2">
              <Button
                type="button"
                onClick={() => void review("approve")}
                disabled={reviewingBusy}
              >
                {reviewingBusy ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : (
                  <Check className="mr-2 h-4 w-4" />
                )}
                Aprobar y aplicar pago
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => void review("reject")}
                disabled={reviewingBusy}
              >
                <X className="mr-2 h-4 w-4" />
                Rechazar
              </Button>
            </div>
          </div>
        ) : null}
      </Panel>

      {/* 2. Generar enlace ----------------------------------------------- */}
      <Panel
        title={
          <span className="inline-flex items-center gap-2">
            <Link2 className="h-4 w-4 text-primary" />
            Generar enlace de pago
          </span>
        }
        subtitle="El deudor ve su saldo real y reporta la transferencia sin crear cuenta"
      >
        <form onSubmit={searchDebtors} className="flex flex-wrap items-end gap-3">
          <div className="min-w-[220px] flex-1 space-y-2">
            <Label className="text-muted-foreground">Buscar deudor</Label>
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Nombre del deudor…"
                className="pl-8"
              />
            </div>
          </div>
          <Button type="submit" variant="outline" disabled={searching}>
            {searching ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : (
              <Search className="mr-2 h-4 w-4" />
            )}
            Buscar
          </Button>
        </form>

        {results ? (
          results.length === 0 ? (
            <p className="mt-3 text-sm text-muted-foreground">
              Ningún deudor activo coincide con “{query.trim()}”.
            </p>
          ) : (
            <div className="mt-3 divide-y divide-border rounded-lg border border-border">
              {results.map((debtor) => (
                <div
                  key={debtor.id}
                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                >
                  <div>
                    <p className="text-sm font-medium text-foreground">
                      {debtor.name}
                    </p>
                    <p className="text-[11px] text-muted-foreground">
                      {debtor.phone_primary ?? "sin teléfono"} · {debtor.status} ·{" "}
                      {formatUsd(debtor.balance)} abiertos
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => void generateLink(debtor)}
                    disabled={
                      debtor.balance <= 0.005 || generatingId === debtor.id
                    }
                  >
                    {generatingId === debtor.id ? (
                      <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Link2 className="mr-2 h-3.5 w-3.5" />
                    )}
                    {debtor.balance <= 0.005 ? "Sin saldo" : "Generar enlace"}
                  </Button>
                </div>
              ))}
            </div>
          )
        ) : null}

        {generated ? (
          <div className="mt-4 rounded-xl border border-emerald-500/40 bg-emerald-500/5 p-4">
            <p className="inline-flex items-center gap-2 text-sm font-medium text-emerald-300">
              <CheckCircle2 className="h-4 w-4" />
              {generated.link.created ? "Enlace creado" : "Enlace activo reutilizado"}
              {" · "}
              {generated.debtor.name}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              Saldo abierto {formatUsd(generated.debtor.balance)} · vence{" "}
              {formatDate(generated.link.expires_at)}
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Input
                readOnly
                value={generated.link.url}
                className="min-w-[260px] flex-1 font-mono text-xs"
                onFocus={(event) => event.currentTarget.select()}
              />
              <Button type="button" size="sm" variant="outline" onClick={() => void copyLink()}>
                {copied ? (
                  <CheckCircle2 className="mr-2 h-3.5 w-3.5 text-emerald-400" />
                ) : (
                  <Copy className="mr-2 h-3.5 w-3.5" />
                )}
                {copied ? "Copiado" : "Copiar"}
              </Button>
              <a
                href={generated.link.url}
                target="_blank"
                rel="noreferrer noopener"
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-muted px-3 text-xs text-muted-foreground transition-colors hover:text-foreground"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Abrir
              </a>
            </div>
            <p className="mt-2 text-[11px] text-muted-foreground">
              Envíalo por WhatsApp o correo. El deudor no necesita cuenta y el
              enlace deja de servir cuando la deuda queda saldada.
            </p>
          </div>
        ) : null}
      </Panel>

      {/* 3. Datos para pagar --------------------------------------------- */}
      <Panel
        title={
          <span className="inline-flex items-center gap-2">
            <Landmark className="h-4 w-4 text-primary" />
            Datos para pagar
          </span>
        }
        subtitle="Lo que ve el deudor en su enlace público"
        actions={
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-2">
              <span className="text-xs text-muted-foreground">
                {settings?.enabled ? "Activo" : "Apagado"}
              </span>
              <Switch
                checked={settings?.enabled ?? false}
                onCheckedChange={(checked) =>
                  updateSettings({ enabled: Boolean(checked) })
                }
                disabled={!canEdit || settingsLoading}
                aria-label="Activar enlaces de pago"
              />
            </div>
            {canEdit ? (
              <Button
                type="button"
                size="sm"
                onClick={() => void saveSettings()}
                disabled={savingSettings || settingsLoading}
              >
                {savingSettings ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : (
                  <Save className="mr-2 h-4 w-4" />
                )}
                Guardar
              </Button>
            ) : (
              <span className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-muted px-3 py-1.5 text-xs text-muted-foreground">
                <ShieldCheck className="h-3.5 w-3.5" />
                Solo administradores
              </span>
            )}
          </div>
        }
      >
        {settingsMeta.migration_pending ? (
          <div className="mb-4 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-200">
            Falta aplicar la migración 135. Ejecuta{" "}
            <span className="font-mono">PROD_UPDATE_135.sql</span> en Supabase y
            recarga.
          </div>
        ) : null}

        {!settingsMeta.site_url_configured ? (
          <div className="mb-4 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-200">
            No hay <span className="font-mono">NEXT_PUBLIC_SITE_URL</span>{" "}
            configurada. Los enlaces se arman con el dominio de la solicitud al
            generarlos, pero el cron de recordatorios no podrá incluirlos.
          </div>
        ) : null}

        {settingsLoading ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            Cargando datos de pago…
          </div>
        ) : !settings ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-200">
            <span>
              {settingsError ?? "No se pudieron cargar los datos de pago."}
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void loadSettings()}
            >
              <RefreshCw className="mr-2 h-4 w-4" />
              Reintentar
            </Button>
          </div>
        ) : (
          <>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <div className="space-y-2">
                <Label className="text-muted-foreground">Banco</Label>
                <Input
                  value={settings.bank_name ?? ""}
                  onChange={(event) =>
                    updateSettings({ bank_name: event.target.value || null })
                  }
                  placeholder="Ej. Banesco"
                  maxLength={120}
                  disabled={!canEdit}
                />
              </div>
              <div className="space-y-2">
                <Label className="text-muted-foreground">Número de cuenta</Label>
                <Input
                  value={settings.account_number ?? ""}
                  onChange={(event) =>
                    updateSettings({ account_number: event.target.value || null })
                  }
                  placeholder="0102 0000 0000 0000 0000"
                  maxLength={40}
                  disabled={!canEdit}
                />
              </div>
              <div className="space-y-2">
                <Label className="text-muted-foreground">Tipo de cuenta</Label>
                <Input
                  value={settings.account_type ?? ""}
                  onChange={(event) =>
                    updateSettings({ account_type: event.target.value || null })
                  }
                  placeholder="Corriente / Ahorro"
                  maxLength={40}
                  disabled={!canEdit}
                />
              </div>
              <div className="space-y-2">
                <Label className="text-muted-foreground">Titular</Label>
                <Input
                  value={settings.account_holder ?? ""}
                  onChange={(event) =>
                    updateSettings({ account_holder: event.target.value || null })
                  }
                  placeholder="Razón social o nombre"
                  maxLength={160}
                  disabled={!canEdit}
                />
              </div>
              <div className="space-y-2">
                <Label className="text-muted-foreground">Documento / RIF</Label>
                <Input
                  value={settings.holder_document ?? ""}
                  onChange={(event) =>
                    updateSettings({
                      holder_document: event.target.value || null,
                    })
                  }
                  placeholder="J-12345678-9"
                  maxLength={40}
                  disabled={!canEdit}
                />
              </div>
              <div className="space-y-2">
                <Label className="text-muted-foreground">
                  Vigencia del enlace (días)
                </Label>
                <Input
                  type="number"
                  min={1}
                  max={90}
                  value={settings.link_expiry_days}
                  onChange={(event) =>
                    updateSettings({
                      link_expiry_days: Number(event.target.value) || 1,
                    })
                  }
                  disabled={!canEdit}
                />
              </div>
              <div className="space-y-2">
                <Label className="text-muted-foreground">Banco del pago móvil</Label>
                <Input
                  value={settings.mobile_payment_bank ?? ""}
                  onChange={(event) =>
                    updateSettings({
                      mobile_payment_bank: event.target.value || null,
                    })
                  }
                  placeholder="Ej. Banesco"
                  maxLength={80}
                  disabled={!canEdit}
                />
              </div>
              <div className="space-y-2">
                <Label className="text-muted-foreground">Teléfono del pago móvil</Label>
                <Input
                  value={settings.mobile_payment_phone ?? ""}
                  onChange={(event) =>
                    updateSettings({
                      mobile_payment_phone: event.target.value || null,
                    })
                  }
                  placeholder="0414 1234567"
                  maxLength={40}
                  disabled={!canEdit}
                />
              </div>
              <div className="space-y-2">
                <Label className="text-muted-foreground">
                  WhatsApp de soporte
                </Label>
                <Input
                  value={settings.support_phone ?? ""}
                  onChange={(event) =>
                    updateSettings({ support_phone: event.target.value || null })
                  }
                  placeholder="+58 414 1234567"
                  maxLength={40}
                  disabled={!canEdit}
                />
                <p className="text-[11px] text-muted-foreground">
                  Alimenta el botón “Enviar comprobante por WhatsApp”.
                </p>
              </div>
            </div>

            <div className="mt-4 space-y-2">
              <Label className="text-muted-foreground">
                Instrucciones adicionales
              </Label>
              <Textarea
                rows={3}
                value={settings.instructions ?? ""}
                onChange={(event) =>
                  updateSettings({ instructions: event.target.value || null })
                }
                placeholder="Ej. Envía el comprobante el mismo día. Los pagos en divisas se reciben en efectivo en oficina."
                maxLength={2000}
                disabled={!canEdit}
              />
            </div>

            <p className="mt-3 text-xs text-muted-foreground">
              Predeterminados de esta instalación:{" "}
              {DEFAULT_PAYMENT_SETTINGS.link_expiry_days} días de vigencia. Si
              el enlace está activo, el deudor verá exactamente estos datos.
            </p>
          </>
        )}
      </Panel>

      {/* 4. Captura automática ------------------------------------------- */}
      <Panel
        title={
          <span className="inline-flex items-center gap-2">
            <ScanLine className="h-4 w-4 text-primary" />
            Captura automática por WhatsApp
          </span>
        }
        subtitle="La foto del pago se lee con IA y entra como comprobante pendiente"
        actions={
          canEdit && settings ? (
            <Button
              type="button"
              size="sm"
              onClick={() => void saveSettings()}
              disabled={savingSettings || settingsLoading}
            >
              {savingSettings ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <Save className="mr-2 h-4 w-4" />
              )}
              Guardar
            </Button>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-muted px-3 py-1.5 text-xs text-muted-foreground">
              <ShieldCheck className="h-3.5 w-3.5" />
              Solo administradores
            </span>
          )
        }
      >
        {settingsMeta.migration_pending ? (
          <div className="mb-4 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-200">
            Falta aplicar la migración 136. Ejecuta{" "}
            <span className="font-mono">PROD_UPDATE_136.sql</span> en Supabase y
            recarga.
          </div>
        ) : null}

        <div
          className={`mb-4 flex items-start gap-3 rounded-lg border px-4 py-3 text-sm ${
            capture?.vision_supported
              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
              : "border-amber-500/40 bg-amber-500/10 text-amber-200"
          }`}
        >
          {capture?.vision_supported ? (
            <Sparkles className="mt-0.5 h-4 w-4 shrink-0" />
          ) : (
            <ScanLine className="mt-0.5 h-4 w-4 shrink-0" />
          )}
          <div>
            {capture?.vision_supported ? (
              <p>
                OCR listo con {capture.provider_label}. Las imágenes que envíen
                los deudores se leen automáticamente.
              </p>
            ) : capture?.configured ? (
              <p>
                El proveedor {capture.provider_label ?? capture.provider} no lee
                imágenes. Configura OpenAI, Gemini, Anthropic o Groq en Ajustes
                → Asistente de IA.
              </p>
            ) : (
              <p>
                No hay proveedor de IA configurado. Sin uno con visión no se
                pueden leer las fotos de comprobantes; el deudor puede seguir
                reportando el pago desde su enlace público.
              </p>
            )}
            <p className="mt-1 text-[11px] opacity-80">
              Todo entra como pendiente: la IA nunca aprueba ni aplica pagos.
            </p>
          </div>
        </div>

        {settingsLoading ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            Cargando preferencias…
          </div>
        ) : !settings ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-200">
            <span>
              {settingsError ?? "No se pudieron cargar las preferencias."}
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void loadSettings()}
            >
              <RefreshCw className="mr-2 h-4 w-4" />
              Reintentar
            </Button>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="flex items-center justify-between gap-4 rounded-xl border border-border bg-card px-4 py-3">
                <div>
                  <p className="text-sm font-medium text-foreground">
                    Leer comprobantes con OCR
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Si el teléfono pertenece a un deudor, la imagen se captura
                    sola. No aplica pagos.
                  </p>
                </div>
                <Switch
                  checked={settings.receipt_capture_enabled}
                  onCheckedChange={(checked) =>
                    updateSettings({
                      receipt_capture_enabled: Boolean(checked),
                    })
                  }
                  disabled={!canEdit || settingsLoading}
                  aria-label="Leer comprobantes con OCR"
                />
              </div>
              <div className="flex items-center justify-between gap-4 rounded-xl border border-border bg-card px-4 py-3">
                <div>
                  <p className="text-sm font-medium text-foreground">
                    Acusar recibo al deudor
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Responde una vez que el comprobante quedó capturado. No se
                    envía si el hilo ya tiene un humano asignado.
                  </p>
                </div>
                <Switch
                  checked={settings.receipt_ack_enabled}
                  onCheckedChange={(checked) =>
                    updateSettings({ receipt_ack_enabled: Boolean(checked) })
                  }
                  disabled={
                    !canEdit || settingsLoading || !settings.receipt_capture_enabled
                  }
                  aria-label="Acusar recibo al deudor"
                />
              </div>
            </div>

            <div className="space-y-2">
              <Label className="text-muted-foreground">
                Texto del acuse
              </Label>
              <Textarea
                rows={3}
                value={settings.receipt_ack_text ?? ""}
                onChange={(event) =>
                  updateSettings({ receipt_ack_text: event.target.value })
                }
                placeholder="¡Gracias! Recibimos tu comprobante y quedó en revisión."
                maxLength={1000}
                disabled={!canEdit || !settings.receipt_ack_enabled}
              />
              <p className="text-[11px] text-muted-foreground">
                Variables disponibles:{" "}
                <span className="font-mono">{"{{deudor}}"}</span>,{" "}
                <span className="font-mono">{"{{monto}}"}</span> y{" "}
                <span className="font-mono">{"{{referencia}}"}</span>.
              </p>
            </div>

            <p className="text-xs text-muted-foreground">
              La captura acepta pagos en dólares y en bolívares. En bolívares se
              usa la tasa del negocio; si no hay tasa registrada, el comprobante
              queda para revisión humana y no se aplica nada.
            </p>
          </div>
        )}
      </Panel>

      <p className="text-xs text-muted-foreground">
        La página pública no muestra documento, teléfono ni correo del deudor.
        Aprobar un comprobante registra el pago en la cartera con la referencia
        bancaria; rechazarlo no toca saldos. Un comprobante aprobado se puede
        anular con motivo: se revierten sus pagos y queda el rastro en la
        bitácora.
      </p>

      <VoidReasonDialog
        open={Boolean(voidingReceipt)}
        onOpenChange={(open) => {
          if (!open) setVoidingReceipt(null);
        }}
        title="Anular comprobante"
        confirmLabel="Anular y revertir pagos"
        description={
          voidingReceipt ? (
            <>
              Se revertirán {moneyPrimaryLabel(voidingReceipt)}
              {moneySecondaryLabel(voidingReceipt)
                ? ` (${moneySecondaryLabel(voidingReceipt)})`
                : ""}{" "}
              de {voidingReceipt.debtor_name ?? "el deudor"} y la cartera
              volverá a quedar como antes de aprobarlo.
            </>
          ) : null
        }
        onConfirm={voidReceipt}
      />
    </div>
  );
}
