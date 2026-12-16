"use client";

// ============================================================
// Consola del agente de cobranza (migración 125).
//
// Tres columnas, como la mesa de trabajo de un call center:
//   izquierda  cola ordenada por riesgo (RPC collection_agent_queue)
//   centro     ficha del deudor, créditos, cuotas y PTP
//   derecha    llamada + registro de la gestión
//
// La cola la calcula el servidor; aquí no se reordena nada. Tomar un
// deudor es una acción explícita (nunca implícita al abrir la ficha):
// así dos agentes no se pisan y el admin ve quién tiene qué.
// ============================================================

import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ComponentType,
} from "react";
import Link from "next/link";
import { toast } from "sonner";
import {
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Clock,
  ExternalLink,
  FileSignature,
  FileText,
  Gauge,
  Headphones,
  History,
  Loader2,
  Mail,
  MessageCircle,
  MessageSquare,
  Mic,
  MicOff,
  Phone,
  PhoneCall,
  PhoneOff,
  RefreshCw,
  Search,
  UserCheck,
  Users,
  Wallet,
  X,
} from "lucide-react";

import { EmptyState } from "@/components/dashboard/empty-state";
import { Panel } from "@/components/metrics/panel";
import { ActionForm } from "@/components/collections/action-form";
import { DebtorChat } from "@/components/collections/debtor-chat";
import { OutboundMessageDialog } from "@/components/collections/outbound-message-dialog";
import { PaymentDialog } from "@/components/collections/payment-dialog";
import { PromiseActions } from "@/components/collections/promise-actions";
import { RenegotiateDialog } from "@/components/collections/renegotiate-dialog";
import { WaitBadge } from "@/components/collections/wait-badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useTelephony } from "@/components/telephony/telephony-provider";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useSmsDrain } from "@/hooks/use-sms-drain";
import {
  DEFAULT_RESPONSE_SLA_MINUTES,
  normalizeSlaMinutes,
} from "@/lib/collections/response";
import {
  QUEUE_RANKS,
  QUEUE_SCOPES,
  SEGMENT_LABELS,
  dueLabel,
  normalizeQueueSearch,
  queueRankLabel,
  queueRankTone,
  type ActionChannelInput,
  type QueueScope,
} from "@/lib/collections/desk";
import {
  canRenegotiatePromise,
  resolutionMessage,
  type PromiseResolution,
} from "@/lib/collections/promise-actions";
import {
  DEBTOR_STATUS_TONE,
  INSTALLMENT_STATUS_TONE,
  PROMISE_STATUS_TONE,
  SEGMENT_TONE,
  daysOverdue,
  formatDate,
  formatUsd,
  installmentBalance,
  isInstallmentOverdue,
  startOfTodayIso,
  todayIso,
} from "@/lib/collections/format";
import {
  COLLECTION_CREDIT_STATUSES,
  COLLECTION_DEBTOR_STATUSES,
  COLLECTION_INSTALLMENT_STATUSES,
  COLLECTION_PROMISE_STATUSES,
  COLLECTION_SEGMENTS,
  labelFor,
  type CollectionAction,
  type CollectionCredit,
  type CollectionDebtorStatus,
  type CollectionInstallment,
  type CollectionOutcome,
  type CollectionPromise,
  type CollectionPromiseAcceptance,
  type CollectionQueueRow,
  type CollectionSegment,
} from "@/types/collections";
import { cn } from "@/lib/utils";

// La cola no tiene scroll interno: se pagina para que la página
// respire y el gestor vea la lista completa sin un segundo scroll.
const PAGE_SIZE = 8;

interface Detail {
  credits: CollectionCredit[];
  installments: CollectionInstallment[];
  promises: CollectionPromise[];
  acceptances: CollectionPromiseAcceptance[];
  actions: CollectionAction[];
}

const EMPTY_DETAIL: Detail = {
  credits: [],
  installments: [],
  promises: [],
  acceptances: [],
  actions: [],
};

interface LinkedCall {
  id: string;
  seconds?: number | null;
}

/**
 * Métricas reales de la jornada del gestor. Se calculan con lo que la
 * base ya registra: tipificaciones (`collection_actions`), promesas
 * (`collection_promises`) y pagos (`collection_payments`). `null`
 * significa "no se pudo leer", nunca cero inventado.
 */
interface DayMetrics {
  actions: number;
  contacts: number;
  promises: number;
  recovered: number;
}

type CockpitTab = "whatsapp" | "sms" | "credits" | "history";

export default function ConsolaCobranzaPage() {
  const supabase = createClient();
  const { user, accountId, accountRole, displayName, profile } = useAuth();
  const userId = user?.id ?? null;
  const isAdmin = accountRole === "admin" || accountRole === "owner";
  const {
    startCall,
    callable,
    phase,
    wrapUp,
    activeCall,
    elapsedLabel,
    muted,
    hangup,
    toggleMute,
  } = useTelephony();

  // Respuestas SMS: sin esto solo llegaban si alguien tenía abierta la
  // página de SMS. Idempotente y compartido con la bandeja.
  useSmsDrain();

  // ---- Cola ----
  const [scope, setScope] = useState<QueueScope>("mine");
  const [search, setSearch] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const [rows, setRows] = useState<CollectionQueueRow[]>([]);
  const [total, setTotal] = useState(0);
  const [loadingQueue, setLoadingQueue] = useState(true);
  const [queueError, setQueueError] = useState<string | null>(null);
  const [slaMinutes, setSlaMinutes] = useState(DEFAULT_RESPONSE_SLA_MINUTES);

  // ---- Ficha ----
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<Detail>(EMPTY_DETAIL);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [outcomes, setOutcomes] = useState<CollectionOutcome[]>([]);
  const [knowledgeBase, setKnowledgeBase] = useState<string | null>(null);

  // ---- Acciones ----
  const [claiming, setClaiming] = useState(false);
  const [linkedCall, setLinkedCall] = useState<LinkedCall | null>(null);
  const [payment, setPayment] = useState<CollectionInstallment | null>(null);
  const [resolvingPromiseId, setResolvingPromiseId] = useState<string | null>(
    null,
  );
  const [renegotiatingPromise, setRenegotiatingPromise] =
    useState<CollectionPromise | null>(null);
  const [actionChannel, setActionChannel] =
    useState<ActionChannelInput>("call");

  // ---- Cockpit ----
  const [activeTab, setActiveTab] = useState<CockpitTab>("whatsapp");
  /** Se incrementa al pulsar WhatsApp para abrir/crear el hilo real. */
  const [chatOpenSignal, setChatOpenSignal] = useState(0);
  const [selectedCreditId, setSelectedCreditId] = useState<string | null>(null);
  const [outbound, setOutbound] = useState<"email" | null>(null);

  // ---- Jornada ----
  const [dayMetrics, setDayMetrics] = useState<DayMetrics | null>(null);
  const [metricsLoading, setMetricsLoading] = useState(true);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);

  const selected = useMemo(
    () => rows.find((row) => row.debtor_id === selectedId) ?? null,
    [rows, selectedId]
  );

  const loadQueue = useCallback(async () => {
    setLoadingQueue(true);
    setQueueError(null);
    try {
      const params = new URLSearchParams({
        scope,
        limit: String(PAGE_SIZE),
        offset: String(offset),
      });
      if (appliedSearch) params.set("q", appliedSearch);

      const response = await fetch(`/api/cobranza/desk?${params.toString()}`);
      const json = (await response.json().catch(() => ({}))) as {
        rows?: CollectionQueueRow[];
        total?: number;
        response_sla_minutes?: number;
        error?: string;
      };

      if (!response.ok) {
        setRows([]);
        setTotal(0);
        setQueueError(
          json.error ?? "No se pudo cargar la cola de trabajo."
        );
        return;
      }

      const list = json.rows ?? [];
      setRows(list);
      setTotal(Number(json.total) || 0);
      setSlaMinutes(normalizeSlaMinutes(json.response_sla_minutes));
      setLastUpdatedAt(new Date().toISOString());
      setSelectedId((current) => {
        if (current && list.some((row) => row.debtor_id === current)) {
          return current;
        }
        return list[0]?.debtor_id ?? null;
      });
    } catch {
      setRows([]);
      setTotal(0);
      setQueueError("Sin conexión con el servidor.");
    } finally {
      setLoadingQueue(false);
    }
  }, [appliedSearch, offset, scope]);

  /**
   * Jornada del gestor. "Hoy" es el día operativo de Venezuela y cada
   * número sale de una tabla real:
   *   gestiones  collection_actions del usuario en el día
   *   contactos  gestiones con tipificación de contacto
   *   PTP        promesas creadas por el usuario (sin cancelar)
   *   recuperado pagos registrados por el usuario
   * Si una consulta falla, el bloque queda en "—" en vez de mentir con 0.
   */
  const loadDayMetrics = useCallback(async () => {
    if (!userId || !accountId) {
      setMetricsLoading(false);
      return;
    }

    setMetricsLoading(true);
    const since = startOfTodayIso();

    const [actionsRes, promisesRes, paymentsRes] = await Promise.all([
      supabase
        .from("collection_actions")
        .select("level1_code")
        .eq("account_id", accountId)
        .eq("user_id", userId)
        .gte("created_at", since),
      supabase
        .from("collection_promises")
        .select("id")
        .eq("account_id", accountId)
        .eq("created_by", userId)
        .neq("status", "cancelled")
        .gte("created_at", since),
      supabase
        .from("collection_payments")
        .select("amount")
        .eq("account_id", accountId)
        .eq("created_by", userId)
        .gte("created_at", since),
    ]);

    if (actionsRes.error || promisesRes.error || paymentsRes.error) {
      console.warn("[cobranza/consola] métricas del día", {
        actions: actionsRes.error,
        promises: promisesRes.error,
        payments: paymentsRes.error,
      });
      setDayMetrics(null);
      setMetricsLoading(false);
      return;
    }

    const actions = (actionsRes.data ?? []) as { level1_code: string | null }[];
    const payments = (paymentsRes.data ?? []) as { amount: number | string }[];

    setDayMetrics({
      actions: actions.length,
      contacts: actions.filter(
        (row) =>
          row.level1_code === "contacted" || row.level1_code === "third_party"
      ).length,
      promises: (promisesRes.data ?? []).length,
      recovered: payments.reduce(
        (sum, row) => sum + (Number(row.amount) || 0),
        0
      ),
    });
    setMetricsLoading(false);
  }, [accountId, supabase, userId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadDayMetrics();
  }, [loadDayMetrics]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadQueue();
  }, [loadQueue]);

  const loadDetail = useCallback(
    async (debtorId: string) => {
      setLoadingDetail(true);
      const [creditRes, installmentRes, promiseRes, acceptanceRes, actionRes] =
        await Promise.all([
          supabase
            .from("collection_credits")
            .select("*")
            .eq("debtor_id", debtorId)
            .order("created_at", { ascending: true }),
          supabase
            .from("collection_installments")
            .select("*")
            .eq("debtor_id", debtorId)
            .order("due_date", { ascending: true }),
          supabase
            .from("collection_promises")
            .select("*")
            .eq("debtor_id", debtorId)
            .order("due_date", { ascending: true }),
          // 146: la ficha no se cae si la migración aún no está.
          supabase
            .from("collection_promise_acceptances")
            .select(
              "id, account_id, debtor_id, promise_id, signer_name, agreement_hash, acceptance_code, accepted_at",
            )
            .eq("debtor_id", debtorId)
            .order("accepted_at", { ascending: false }),
          supabase
            .from("collection_actions")
            .select("*")
            .eq("debtor_id", debtorId)
            .order("created_at", { ascending: false })
            .limit(20),
        ]);

      setLoadingDetail(false);

      const failed =
        creditRes.error || installmentRes.error || promiseRes.error || actionRes.error;
      if (failed) {
        console.error("[cobranza/consola] detalle", failed);
        toast.error("No se pudo cargar la ficha del deudor");
        return;
      }

      setDetail({
        credits: (creditRes.data ?? []) as CollectionCredit[],
        installments: (installmentRes.data ?? []) as CollectionInstallment[],
        promises: (promiseRes.data ?? []) as CollectionPromise[],
        acceptances: acceptanceRes.error
          ? []
          : ((acceptanceRes.data ?? []) as CollectionPromiseAcceptance[]),
        actions: (actionRes.data ?? []) as CollectionAction[],
      });
    },
    [supabase]
  );

  useEffect(() => {
    if (!selectedId) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setDetail(EMPTY_DETAIL);
      return;
    }
    void loadDetail(selectedId);
  }, [loadDetail, selectedId]);

  // Catálogo de tipificaciones (solo para traducir el historial) y
  // enlace a la wiki. `select('*')` evita romper si la 125 aún no está.
  useEffect(() => {
    let active = true;
    void (async () => {
      let outcomeQuery = supabase
        .from("collection_outcomes")
        .select("id, account_id, code, label, level, parent_code, requires_amount, requires_date, requires_reason, active, sort, created_at")
        .eq("active", true);
      if (accountId) {
        outcomeQuery = outcomeQuery.or(
          `account_id.is.null,account_id.eq.${accountId}`
        );
      }

      const [outcomeRes, settingsRes] = await Promise.all([
        outcomeQuery,
        supabase.from("collection_settings").select("*").maybeSingle(),
      ]);
      if (!active) return;
      if (outcomeRes.data) {
        setOutcomes(outcomeRes.data as CollectionOutcome[]);
      }
      const url = (settingsRes.data as { knowledge_base_url?: unknown } | null)
        ?.knowledge_base_url;
      setKnowledgeBase(typeof url === "string" && url.trim() ? url.trim() : null);
    })();
    return () => {
      active = false;
    };
  }, [accountId, supabase]);

  // La llamada cerrada trae la duración real: se guarda para que la
  // gestión quede vinculada aunque el agente cierre el wrap-up.
  useEffect(() => {
    if (!wrapUp || !selectedId) return;
    const matches =
      wrapUp.call.collection_debtor_id === selectedId ||
      wrapUp.call.id === linkedCall?.id;
    if (matches) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setLinkedCall({ id: wrapUp.call.id, seconds: wrapUp.seconds });
    }
  }, [linkedCall?.id, selectedId, wrapUp]);

  const outcomeLabels = useMemo(() => {
    const map = new Map<string, string>();
    for (const outcome of outcomes) {
      if (outcome.account_id || !map.has(outcome.code)) {
        map.set(outcome.code, outcome.label);
      }
    }
    return map;
  }, [outcomes]);

  function chooseScope(next: QueueScope) {
    if (next === scope) return;
    setScope(next);
    setOffset(0);
  }

  function applySearch(event: React.FormEvent) {
    event.preventDefault();
    setOffset(0);
    const normalized = normalizeQueueSearch(search);
    setSearch(normalized);
    setAppliedSearch(normalized);
  }

  function clearSearch() {
    setSearch("");
    setAppliedSearch("");
    setOffset(0);
  }

  function selectDebtor(id: string) {
    if (id === selectedId) return;
    // La ficha anterior no debe seguir visible mientras llega la nueva.
    setDetail(EMPTY_DETAIL);
    setSelectedId(id);
    setLinkedCall(null);
    setActionChannel("call");
    setActiveTab("whatsapp");
    setChatOpenSignal(0);
    // En una pantalla angosta la ficha queda debajo de la cola: sin esto
    // el clic parece no haber hecho nada.
    if (window.matchMedia("(max-width: 1279px)").matches) {
      requestAnimationFrame(() => {
        document.getElementById("ficha-deudor")?.scrollIntoView({
          behavior: "smooth",
          block: "start",
        });
      });
    }
    setSelectedCreditId(null);
  }

  useEffect(() => {
    // Al cambiar de deudor la gestión vuelve a canal llamada hasta que
    // el agente envíe un WhatsApp o lo cambie a mano.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setActionChannel("call");
    setActiveTab("whatsapp");
    setChatOpenSignal(0);
    setSelectedCreditId(null);
  }, [selectedId]);

  // Al cargar el detalle, abre por defecto el primer crédito con saldo.
  useEffect(() => {
    if (selectedCreditId) return;
    const first = detail.credits.find((credit) => {
      const rows = detail.installments.filter(
        (installment) => installment.credit_id === credit.id
      );
      return rows.some(
        (installment) =>
          installment.status === "pending" || installment.status === "partial"
      );
    });
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSelectedCreditId(first?.id ?? detail.credits[0]?.id ?? null);
  }, [detail.credits, detail.installments, selectedCreditId]);

  function openWhatsapp() {
    setActiveTab("whatsapp");
    setChatOpenSignal((signal) => signal + 1);
  }

  /**
   * SMS vive en la misma bandeja que WhatsApp: el tab abre el hilo real
   * del contacto (o lo crea si aún no existe) y se responde con el mismo
   * compositor. Antes solo había un diálogo de envío rápido y el hilo
   * SMS no se podía abrir desde la consola.
   */
  function openSms() {
    setActiveTab("sms");
    setChatOpenSignal((signal) => signal + 1);
  }

  async function toggleClaim(action: "claim" | "release") {
    if (!selected) return;
    setClaiming(true);
    try {
      const response = await fetch(
        `/api/cobranza/debtors/${selected.debtor_id}/claim`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action }),
        }
      );
      const json = (await response.json().catch(() => ({}))) as {
        error?: string;
      };
      if (!response.ok) {
        toast.error(json.error ?? "No se pudo actualizar la asignación");
        return;
      }
      toast.success(
        action === "claim"
          ? `Tomaste a ${selected.name}`
          : "Deudor devuelto a la cola"
      );

      // Tomar desde "Sin asignar" mueve al gestor a su propia cola,
      // que es donde va a seguir trabajando el caso.
      if (action === "claim" && scope === "unassigned") {
        setOffset(0);
        setScope("mine");
        await loadDetail(selected.debtor_id);
      } else {
        await Promise.all([loadQueue(), loadDetail(selected.debtor_id)]);
      }
    } catch {
      toast.error("Sin conexión con el servidor");
    } finally {
      setClaiming(false);
    }
  }

  async function callDebtor() {
    if (!selected) return;
    if (!selected.phone_primary) {
      toast.error("El deudor no tiene teléfono registrado");
      return;
    }
    const call = await startCall(selected.phone_primary, {
      collectionDebtorId: selected.debtor_id,
    });
    if (call) setLinkedCall({ id: call.id, seconds: null });
  }

  async function handleSaved() {
    if (!selected) return;
    setLinkedCall(null);
    await Promise.all([
      loadQueue(),
      loadDetail(selected.debtor_id),
      loadDayMetrics(),
    ]);
  }

  async function handleResolvePromise(
    promise: CollectionPromise,
    status: PromiseResolution,
  ) {
    setResolvingPromiseId(promise.id);
    try {
      const response = await fetch(
        `/api/cobranza/promises/${promise.id}/resolve`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ status }),
        },
      );
      const json = (await response.json().catch(() => ({}))) as {
        error?: string;
      };

      if (!response.ok) {
        throw new Error(json.error ?? "No se pudo actualizar la PTP.");
      }

      toast.success(resolutionMessage(status, selected?.name));
      // La cola depende de las PTP rotas; la ficha, de su estado.
      await Promise.all([loadQueue(), loadDetail(promise.debtor_id)]);
    } catch (resolveError) {
      toast.error(
        resolveError instanceof Error
          ? resolveError.message
          : "No se pudo actualizar la PTP.",
      );
    } finally {
      setResolvingPromiseId(null);
    }
  }

  async function refreshAll() {
    await Promise.all([
      loadQueue(),
      selectedId ? loadDetail(selectedId) : Promise.resolve(),
      loadDayMetrics(),
    ]);
  }

  const days = selected ? daysOverdueFromRow(selected) : 0;
  const openPromises = selected?.open_promises ?? 0;
  const nextPromise = selected?.next_promise_due ?? null;
  const isMine = selected?.is_mine ?? false;
  const claimedByOther = Boolean(selected?.assigned_to) && !isMine;
  const canClaim = !claimedByOther || isAdmin;
  const pageEnd = offset + rows.length;
  const hasPrev = offset > 0;
  const hasNext = pageEnd < total;
  const dialing = phase === "connecting" || phase === "ringing" || phase === "active";

  return (
    <div className="cobranza-cockpit -mx-4 -my-4 min-h-[calc(100vh-3.5rem)] bg-background px-4 py-4 text-foreground sm:-mx-6 sm:-my-6 sm:rounded-2xl sm:border sm:border-border sm:px-5 sm:py-5">
      {/* ------------------------------------------------ Barra superior */}
      <header className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-primary/30 bg-primary/10 text-primary">
            <Headphones className="h-5 w-5" />
          </span>
          <div>
            <p className="text-sm font-semibold tracking-tight text-foreground">
              Cobranza
            </p>
            <p className="text-[11px] text-muted-foreground">Mesa de cobranza</p>
          </div>
          <span
            className={cn(
              "ml-1 inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px]",
              callable
                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                : "border-border bg-muted/40 text-muted-foreground"
            )}
            title={
              callable
                ? "El softphone está conectado y listo para marcar"
                : "El softphone no está configurado o no tienes permiso"
            }
          >
            <span
              className={cn(
                "h-1.5 w-1.5 rounded-full",
                callable ? "bg-emerald-400" : "bg-muted-foreground"
              )}
            />
            {callable ? "Telefonía lista" : "Telefonía no lista"}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <TopMetric
            label="Gestiones hoy"
            value={metricText(dayMetrics?.actions, metricsLoading)}
          />
          <TopMetric
            label="Contactos"
            value={metricText(dayMetrics?.contacts, metricsLoading)}
          />
          <TopMetric
            label="PTP"
            value={metricText(dayMetrics?.promises, metricsLoading)}
          />
          <TopMetric
            label="Recuperado"
            value={
              dayMetrics
                ? formatUsd(dayMetrics.recovered)
                : metricsLoading
                  ? "…"
                  : "—"
            }
            tone="text-emerald-300"
          />
          <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-muted/30 px-2.5 py-1 text-[11px] text-muted-foreground">
            <span
              className={cn(
                "h-1.5 w-1.5 rounded-full",
                loadingQueue ? "bg-amber-400" : "bg-emerald-400"
              )}
            />
            {loadingQueue
              ? "Sincronizando…"
              : lastUpdatedAt
                ? `Actualizado ${formatClock(lastUpdatedAt)}`
                : "Sin sincronizar"}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void refreshAll()}
            disabled={loadingQueue}
            title="Actualizar cola, ficha y métricas"
          >
            {loadingQueue ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <RefreshCw className="h-4 w-4" />
            )}
          </Button>
          {isAdmin ? (
            <Link
              href="/cobranza/supervision"
              className={buttonVariants({ variant: "outline", size: "sm" })}
            >
              <Gauge className="mr-2 h-4 w-4" />
              Supervisión
            </Link>
          ) : null}
          {knowledgeBase ? (
            <a
              href={knowledgeBase}
              target="_blank"
              rel="noreferrer noopener"
              className={buttonVariants({ variant: "outline", size: "sm" })}
            >
              <BookOpen className="mr-2 h-4 w-4" />
              Guiones
              <ExternalLink className="ml-2 h-3.5 w-3.5" />
            </a>
          ) : isAdmin ? (
            <Link
              href="/cobranza/configuracion"
              className={buttonVariants({ variant: "ghost", size: "sm" })}
            >
              <BookOpen className="mr-2 h-4 w-4" />
              Guiones
            </Link>
          ) : null}
        </div>

        <div className="flex items-center gap-2 border-l border-border pl-3">
          <span className="flex h-9 w-9 items-center justify-center rounded-full bg-primary/15 text-xs font-semibold text-primary">
            {initials(displayName || "Agente")}
          </span>
          <div className="min-w-0">
            <p className="truncate text-xs font-medium text-foreground">
              {displayName || "Agente"}
            </p>
            <p className="truncate text-[11px] text-muted-foreground">
              {profile?.role_title?.trim() ||
                (accountRole === "owner"
                  ? "Propietario"
                  : isAdmin
                    ? "Administrador"
                    : "Agente")}
            </p>
          </div>
        </div>
      </header>

      {queueError ? (
        <div className="mt-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-200">
          {queueError}
        </div>
      ) : null}

      <div className="mt-4 grid gap-3 xl:grid-cols-[260px_minmax(0,1fr)] 2xl:grid-cols-[300px_minmax(0,1fr)_360px]">
        {/* ------------------------------------------------ Cola */}
        <aside className="space-y-3">
          <div className="rounded-xl border border-border bg-card">
            <div className="border-b border-border px-3 py-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <p className="text-sm font-semibold text-foreground">
                    Cola de trabajo
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {total} deudor{total === 1 ? "" : "es"}
                  </p>
                </div>
                <Users className="h-4 w-4 text-muted-foreground" />
              </div>

              <div className="mt-3 flex flex-wrap gap-1">
                {QUEUE_SCOPES.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() => chooseScope(option.value)}
                    className={cn(
                      "rounded-full border px-2.5 py-1 text-[11px] font-medium transition",
                      scope === option.value
                        ? "border-primary/60 bg-primary/15 text-primary"
                        : "border-border bg-muted/30 text-muted-foreground hover:text-foreground"
                    )}
                  >
                    {option.label}
                  </button>
                ))}
              </div>

              <form onSubmit={applySearch} className="mt-3 flex gap-1.5">
                <div className="relative flex-1">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder="Nombre, cédula o teléfono"
                    className="h-8 pl-8 pr-7 text-xs"
                  />
                  {search ? (
                    <button
                      type="button"
                      onClick={clearSearch}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                      aria-label="Limpiar búsqueda"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  ) : null}
                </div>
                <Button type="submit" size="sm" variant="outline" className="h-8 px-2">
                  <Search className="h-3.5 w-3.5" />
                </Button>
              </form>
            </div>

            <div className="space-y-1.5 p-2">
              {loadingQueue ? (
                <div className="flex items-center justify-center py-10 text-sm text-muted-foreground">
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Cargando cola…
                </div>
              ) : rows.length === 0 ? (
                <div className="px-2 py-8 text-center">
                  <p className="text-sm text-muted-foreground">
                    No hay deudores en este filtro.
                  </p>
                  {scope === "mine" ? (
                    <button
                      type="button"
                      onClick={() => chooseScope("unassigned")}
                      className="mt-2 text-xs font-medium text-primary hover:underline"
                    >
                      Ver deudores sin asignar
                    </button>
                  ) : null}
                </div>
              ) : (
                rows.map((row) => (
                  <QueueItem
                    key={row.debtor_id}
                    row={row}
                    slaMinutes={slaMinutes}
                    active={row.debtor_id === selectedId}
                    onClick={() => selectDebtor(row.debtor_id)}
                  />
                ))
              )}
            </div>

            <div className="flex items-center justify-between border-t border-border px-2 py-2 text-xs text-muted-foreground">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 px-2"
                disabled={!hasPrev || loadingQueue}
                onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
                title="Página anterior"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </Button>
              <span>
                {total === 0
                  ? "Sin clientes"
                  : `Mostrando ${offset + 1}–${pageEnd} de ${total}`}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 px-2"
                disabled={!hasNext || loadingQueue}
                onClick={() => setOffset(offset + PAGE_SIZE)}
                title="Página siguiente"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>

          <div className="rounded-xl border border-border bg-card p-3">
            <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
              Orden de la cola
            </p>
            <ul className="mt-2 space-y-1.5">
              {QUEUE_RANKS.map((rank) => (
                <li key={rank.value} className="flex items-center gap-2 text-xs">
                  <span className={cn("h-2 w-2 rounded-full border", rank.tone)} />
                  <span className="text-muted-foreground">{rank.label}</span>
                </li>
              ))}
            </ul>
          </div>
        </aside>

        {/* ------------------------------------------------ Ficha */}
        <section id="ficha-deudor" className="min-w-0 scroll-mt-4 space-y-3">
          {!selected ? (
            <Panel>
              <EmptyState
                icon={Users}
                title="Elige un deudor de la cola"
                hint="A la izquierda están tus casos ordenados por riesgo: promesas vencidas, mora y luego los que aún están al día."
              />
            </Panel>
          ) : (
            <>
              <section className="overflow-hidden rounded-xl border border-border bg-card">
                <div className="bg-gradient-to-br from-[#171c2e] via-card to-card px-4 pb-3 pt-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="truncate text-xl font-semibold text-foreground">
                          {selected.name}
                        </h2>
                        {selected.document_number ? (
                          <span className="rounded-md border border-border bg-muted/40 px-2 py-0.5 text-[11px] text-muted-foreground">
                            {selected.document_number}
                          </span>
                        ) : null}
                        <StatusChip
                          label={labelFor(COLLECTION_SEGMENTS, selected.segment)}
                          tone={SEGMENT_TONE[selected.segment]}
                        />
                        <StatusChip
                          label={labelFor(
                            COLLECTION_DEBTOR_STATUSES,
                            selected.status
                          )}
                          tone={
                            DEBTOR_STATUS_TONE[
                              selected.status as CollectionDebtorStatus
                            ]
                          }
                        />
                        <span className="rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary">
                          Score {Math.round(Number(selected.priority_score) || 0)}/100
                        </span>
                      </div>

                      <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                        <span className="inline-flex items-center gap-1.5">
                          <Phone className="h-3.5 w-3.5" />
                          {selected.phone_primary ?? "Sin teléfono"}
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                          <Mail className="h-3.5 w-3.5" />
                          {selected.email ?? "Sin correo"}
                        </span>
                      </div>

                      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
                        <span
                          className={cn(
                            "inline-flex items-center gap-1 rounded-md border px-2 py-0.5",
                            isMine
                              ? "border-primary/40 bg-primary/10 text-primary"
                              : claimedByOther
                                ? "border-border bg-muted/40 text-muted-foreground"
                                : "border-amber-500/40 bg-amber-500/10 text-amber-300"
                          )}
                        >
                          <UserCheck className="h-3 w-3" />
                          {isMine
                            ? "Tu deudor"
                            : claimedByOther
                              ? `Asignado a ${selected.agent_name ?? "otro gestor"}`
                              : "Sin asignar"}
                        </span>
                        {selected.awaiting_reply ? (
                          <WaitBadge
                            minutes={selected.waiting_minutes}
                            slaMinutes={slaMinutes}
                            label="Respondió por WhatsApp"
                            className="rounded-md px-2 py-0.5"
                          />
                        ) : null}
                        <span className="inline-flex items-center gap-1 rounded-md border border-border bg-muted/40 px-2 py-0.5 text-muted-foreground">
                          <Clock className="h-3 w-3" />
                          {selected.last_action_at
                            ? formatDateTime(selected.last_action_at)
                            : "Sin gestiones"}
                        </span>
                        {selected.last_level1 ? (
                          <span className="inline-flex items-center gap-1 rounded-md border border-border bg-muted/40 px-2 py-0.5 text-muted-foreground">
                            {outcomeLabels.get(selected.last_level1) ??
                              selected.last_level1}
                            {selected.last_level2
                              ? ` · ${
                                  outcomeLabels.get(selected.last_level2) ??
                                  selected.last_level2
                                }`
                              : ""}
                          </span>
                        ) : null}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {!isMine ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => void toggleClaim("claim")}
                          disabled={claiming || !canClaim}
                          title={
                            canClaim
                              ? "Tomar este deudor"
                              : `Lo tiene ${selected.agent_name ?? "otro gestor"}`
                          }
                        >
                          {claiming ? (
                            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                          ) : (
                            <UserCheck className="mr-2 h-4 w-4" />
                          )}
                          Tomar
                        </Button>
                      ) : (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => void toggleClaim("release")}
                          disabled={claiming}
                        >
                          Soltar
                        </Button>
                      )}
                    </div>
                  </div>

                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={openWhatsapp}
                      disabled={!selected.phone_primary}
                      className="border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/15 hover:text-emerald-200"
                      title="Abrir la conversación real de WhatsApp en la bandeja"
                    >
                      <MessageCircle className="mr-2 h-4 w-4" />
                      WhatsApp
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={openSms}
                      disabled={!selected.phone_primary}
                      title="Abrir el hilo SMS del deudor en la bandeja"
                    >
                      <MessageSquare className="mr-2 h-4 w-4" />
                      SMS
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setOutbound("email")}
                      disabled={!selected.email}
                      title={
                        selected.email
                          ? "Enviar un correo desde el buzón conectado"
                          : "El deudor no tiene correo registrado"
                      }
                    >
                      <Mail className="mr-2 h-4 w-4" />
                      Correo
                    </Button>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-px border-t border-border bg-border sm:grid-cols-4">
                  <HeroStat
                    label="Saldo total"
                    value={formatUsd(selected.balance)}
                    hint={`${selected.open_installments} cuota${
                      selected.open_installments === 1 ? "" : "s"
                    } abierta${selected.open_installments === 1 ? "" : "s"}`}
                  />
                  <HeroStat
                    label="Saldo vencido"
                    value={formatUsd(selected.overdue_balance)}
                    hint={
                      days > 0 ? `${days} días de mora` : "Sin cuotas vencidas"
                    }
                    tone={selected.overdue_balance > 0 ? "text-red-300" : undefined}
                  />
                  <HeroStat
                    label="Promesas"
                    value={String(openPromises)}
                    hint={
                      nextPromise
                        ? `Próxima: ${dueLabel(nextPromise, todayIso())}`
                        : "Sin PTP vigente"
                    }
                  />
                  <HeroStat
                    label="Prioridad"
                    value={String(Math.round(Number(selected.priority_score) || 0))}
                    hint={queueRankLabel(selected.queue_rank)}
                  />
                </div>

                {selected.priority_reason ? (
                  <p className="border-t border-border bg-card px-4 py-2 text-xs text-muted-foreground">
                    <span className="font-medium text-foreground">Prioridad:</span>{" "}
                    {selected.priority_reason}
                  </p>
                ) : null}
              </section>

              <div className="overflow-hidden rounded-xl border border-border bg-card">
                <div className="flex flex-wrap items-center gap-1 border-b border-border px-2 pt-1">
                  <CockpitTabButton
                    active={activeTab === "whatsapp"}
                    onClick={() => {
                      setActiveTab("whatsapp");
                      setChatOpenSignal(0);
                    }}
                    icon={MessageCircle}
                    label="WhatsApp"
                  />
                  <CockpitTabButton
                    active={activeTab === "sms"}
                    onClick={() => {
                      setActiveTab("sms");
                      setChatOpenSignal(0);
                    }}
                    icon={MessageSquare}
                    label="SMS"
                  />
                  <CockpitTabButton
                    active={activeTab === "credits"}
                    onClick={() => setActiveTab("credits")}
                    icon={FileText}
                    label={`Créditos y cuotas (${detail.credits.length})`}
                  />
                  <CockpitTabButton
                    active={activeTab === "history"}
                    onClick={() => setActiveTab("history")}
                    icon={History}
                    label={`Historial (${detail.actions.length})`}
                  />
                </div>

                <div className="p-3">
                  {activeTab === "whatsapp" ? (
                    <DebtorChat
                      key={`${selected.debtor_id}-whatsapp`}
                      debtorId={selected.debtor_id}
                      debtorName={selected.name}
                      channel="whatsapp"
                      openSignal={chatOpenSignal}
                      onSent={() => setActionChannel("whatsapp")}
                    />
                  ) : activeTab === "sms" ? (
                    <DebtorChat
                      key={`${selected.debtor_id}-sms`}
                      debtorId={selected.debtor_id}
                      debtorName={selected.name}
                      channel="sms"
                      openSignal={chatOpenSignal}
                      onSent={() => setActionChannel("sms")}
                    />
                  ) : activeTab === "credits" ? (
                    <CreditsTab
                      loading={loadingDetail}
                      credits={detail.credits}
                      installments={detail.installments}
                      selectedCreditId={selectedCreditId}
                      onSelectCredit={setSelectedCreditId}
                      onPay={setPayment}
                    />
                  ) : (
                    <HistoryTab
                      promises={detail.promises}
                      acceptances={detail.acceptances}
                      actions={detail.actions}
                      outcomeLabels={outcomeLabels}
                      userId={userId}
                      resolvingPromiseId={resolvingPromiseId}
                      isAdmin={isAdmin}
                      onResolvePromise={handleResolvePromise}
                      onRenegotiatePromise={setRenegotiatingPromise}
                    />
                  )}
                </div>
              </div>
            </>
          )}
        </section>

        {/* ------------------------------------------------ Gestión */}
        <aside className="space-y-3 xl:col-span-2 2xl:col-span-1">
          {!selected ? (
            <Panel title="Gestión">
              <p className="text-sm text-muted-foreground">
                Selecciona un deudor para registrar la llamada.
              </p>
            </Panel>
          ) : (
            <>
              <Panel
                title={
                  <span className="flex items-center gap-2">
                    <PhoneCall className="h-4 w-4" />
                    {dialing ? "Llamada en curso" : "Llamada"}
                  </span>
                }
                subtitle={
                  dialing
                    ? `Marcando a ${
                        activeCall?.to_number ?? selected.phone_primary ?? ""
                      }`
                    : "Marca y la gestión queda ligada a la llamada"
                }
                actions={
                  !dialing ? (
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => void callDebtor()}
                      disabled={!callable || !selected.phone_primary}
                    >
                      <Phone className="mr-1.5 h-3.5 w-3.5" />
                      Marcar
                    </Button>
                  ) : null
                }
              >
                {dialing ? (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2">
                      <div className="min-w-0">
                        <p className="text-[10px] font-semibold uppercase tracking-wide text-emerald-300/80">
                          {phase === "active" ? "En llamada" : "Conectando"}
                        </p>
                        <p className="truncate text-sm font-medium text-foreground">
                          {activeCall?.to_number ??
                            selected.phone_primary ??
                            "Sin número"}
                        </p>
                      </div>
                      <span className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-1 text-xs font-medium tabular-nums text-emerald-300">
                        {elapsedLabel}
                      </span>
                    </div>
                    <div className="flex gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        className="flex-1"
                        onClick={() => void toggleMute()}
                        disabled={phase !== "active"}
                      >
                        {muted ? (
                          <MicOff className="mr-2 h-4 w-4" />
                        ) : (
                          <Mic className="mr-2 h-4 w-4" />
                        )}
                        {muted ? "Activar" : "Silenciar"}
                      </Button>
                      <Button
                        type="button"
                        variant="destructive"
                        className="flex-1"
                        onClick={() => void hangup()}
                      >
                        <PhoneOff className="mr-2 h-4 w-4" />
                        Colgar
                      </Button>
                    </div>
                    {linkedCall ? (
                      <p className="inline-flex items-center gap-1.5 text-[11px] text-emerald-300">
                        <PhoneCall className="h-3.5 w-3.5" />
                        La gestión quedará ligada a esta llamada
                      </p>
                    ) : null}
                  </div>
                ) : (
                  <div className="space-y-2.5 text-xs text-muted-foreground">
                    <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-card-2 px-3 py-2">
                      <div className="min-w-0">
                        <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                          Teléfono del deudor
                        </p>
                        <p className="truncate text-sm font-medium text-foreground">
                          {selected.phone_primary ?? "Sin teléfono registrado"}
                        </p>
                      </div>
                      <PhoneCall
                        className={cn(
                          "h-4 w-4",
                          callable ? "text-primary" : "text-muted-foreground"
                        )}
                      />
                    </div>
                    {linkedCall ? (
                      <p className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-emerald-300">
                        <PhoneCall className="h-3.5 w-3.5" />
                        Llamada vinculada
                        {typeof linkedCall.seconds === "number"
                          ? ` · ${formatDuration(linkedCall.seconds)}`
                          : ""}
                      </p>
                    ) : (
                      <p>
                        Si marcas desde aquí, la gestión guarda el vínculo con la
                        llamada y su duración.
                      </p>
                    )}
                    {!callable ? (
                      <p className="text-amber-300">
                        El softphone no está listo. Revisa Telefonía.
                      </p>
                    ) : null}
                  </div>
                )}
              </Panel>

              <Panel
                title="Registrar gestión"
                subtitle="Tipificación obligatoria"
              >
                <ActionForm
                  key={selected.debtor_id}
                  debtorId={selected.debtor_id}
                  debtorName={selected.name}
                  daysOverdue={days}
                  overdueBalance={selected.overdue_balance}
                  balance={selected.balance}
                  isAdmin={isAdmin}
                  accountId={accountId}
                  callSession={linkedCall}
                  channel={actionChannel}
                  onChannelChange={setActionChannel}
                  onSaved={() => void handleSaved()}
                />
              </Panel>

              <Panel title="Siguiente" subtitle="Después de guardar">
                <div className="space-y-2">
                  <p className="text-xs text-muted-foreground">
                    Avanza al siguiente deudor de la cola sin volver al
                    principio.
                  </p>
                  <Button
                    type="button"
                    variant="outline"
                    className="w-full"
                    disabled={!nextRow(rows, selectedId)}
                    onClick={() => {
                      const next = nextRow(rows, selectedId);
                      if (next) selectDebtor(next.debtor_id);
                    }}
                  >
                    Siguiente deudor
                    <ChevronRight className="ml-2 h-4 w-4" />
                  </Button>
                  <Link
                    href={`/cobranza/cartera/${selected.debtor_id}`}
                    className={buttonVariants({
                      variant: "ghost",
                      size: "sm",
                      className: "w-full",
                    })}
                  >
                    Ver ficha completa
                  </Link>
                </div>
              </Panel>
            </>
          )}
        </aside>

      </div>

      <PaymentDialog
        installment={payment}
        open={Boolean(payment)}
        contentClassName="cobranza-cockpit"
        onOpenChange={(open) => {
          if (!open) setPayment(null);
        }}
        onSaved={() => {
          setPayment(null);
          void loadDayMetrics();
          if (selected) {
            void Promise.all([loadQueue(), loadDetail(selected.debtor_id)]);
          }
        }}
      />

      <RenegotiateDialog
        promise={renegotiatingPromise}
        open={Boolean(renegotiatingPromise)}
        contentClassName="cobranza-cockpit"
        onOpenChange={(open) => {
          if (!open) setRenegotiatingPromise(null);
        }}
        onSaved={() => {
          setRenegotiatingPromise(null);
          void loadDayMetrics();
          if (selected) {
            void Promise.all([loadQueue(), loadDetail(selected.debtor_id)]);
          }
        }}
      />

      <OutboundMessageDialog
        open={Boolean(outbound)}
        channel={outbound}
        onOpenChange={(open) => {
          if (!open) setOutbound(null);
        }}
        debtorName={selected?.name ?? ""}
        phone={selected?.phone_primary ?? null}
        email={selected?.email ?? null}
        onSent={(channel) => setActionChannel(channel)}
      />
    </div>
  );
}

// ------------------------------------------------------------
// Piezas
// ------------------------------------------------------------

function QueueItem({
  row,
  slaMinutes,
  active,
  onClick,
}: {
  row: CollectionQueueRow;
  slaMinutes: number;
  active: boolean;
  onClick: () => void;
}) {
  const promiseDue = row.next_promise_due;
  const days = daysOverdueFromRow(row);

  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "w-full rounded-lg border p-2.5 text-left transition",
        active
          ? "border-primary/60 bg-primary/10"
          : "border-border bg-card-2/60 hover:border-primary/30 hover:bg-accent"
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            className={cn("h-2 w-2 shrink-0 rounded-full border", queueRankTone(row.queue_rank))}
            title={queueRankLabel(row.queue_rank)}
          />
          <p className="truncate text-sm font-medium text-foreground">{row.name}</p>
        </div>
        <span className="shrink-0 text-xs font-medium tabular-nums text-foreground">
          {formatUsd(row.balance)}
        </span>
      </div>

      <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <span className="truncate">
          {row.document_number ?? "Sin cédula"}
          {row.phone_primary ? ` · ${row.phone_primary}` : ""}
        </span>
        <span className="shrink-0">{SEGMENT_LABELS[row.segment as CollectionSegment] ?? row.segment}</span>
      </div>

      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px]">
        {row.awaiting_reply ? (
          <WaitBadge
            minutes={row.waiting_minutes}
            slaMinutes={slaMinutes}
            className="text-[11px]"
          />
        ) : null}
        {row.overdue_balance > 0 ? (
          <span className="text-red-300">
            Vencido {formatUsd(row.overdue_balance)}
            {days > 0 ? ` · ${days}d` : ""}
          </span>
        ) : null}
        {promiseDue ? (
          <span className="text-amber-300">
            PTP {dueLabel(promiseDue, todayIso())}
          </span>
        ) : null}
        {row.broken_promises > 0 ? (
          <span className="text-red-300">
            {row.broken_promises} PTP rota{row.broken_promises === 1 ? "" : "s"}
          </span>
        ) : null}
        {!row.assigned_to ? (
          <span className="text-muted-foreground">Sin asignar</span>
        ) : row.is_mine ? (
          <span className="text-primary">Tuyo</span>
        ) : (
          <span className="truncate text-muted-foreground">{row.agent_name}</span>
        )}
      </div>
    </button>
  );
}

function StatusChip({ label, tone }: { label: string; tone: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium",
        tone
      )}
    >
      {label}
    </span>
  );
}

/** Cifra compacta de la jornada en la barra superior. */
function TopMetric({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone?: string;
}) {
  return (
    <div className="flex min-w-[86px] flex-col rounded-lg border border-border bg-muted/20 px-3 py-1.5">
      <span className="text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
        {label}
      </span>
      <span
        className={cn(
          "text-sm font-semibold tabular-nums text-foreground",
          tone
        )}
      >
        {value}
      </span>
    </div>
  );
}

/** Pestaña del bloque central (WhatsApp / créditos / historial). */
function CockpitTabButton({
  active,
  onClick,
  icon: Icon,
  label,
}: {
  active: boolean;
  onClick: () => void;
  icon: ComponentType<{ className?: string }>;
  label: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-t-lg border-b-2 px-3 py-2 text-xs font-medium transition-colors",
        active
          ? "border-primary text-foreground"
          : "border-transparent text-muted-foreground hover:text-foreground"
      )}
    >
      <Icon className="h-3.5 w-3.5" />
      {label}
    </button>
  );
}

/**
 * Pestaña de créditos: una tarjeta por crédito con su cuota próxima y
 * una barra de avance. Al elegirla se despliega el detalle de cuotas.
 */
function CreditsTab({
  loading,
  credits,
  installments,
  selectedCreditId,
  onSelectCredit,
  onPay,
}: {
  loading: boolean;
  credits: CollectionCredit[];
  installments: CollectionInstallment[];
  selectedCreditId: string | null;
  onSelectCredit: (id: string) => void;
  onPay: (installment: CollectionInstallment) => void;
}) {
  if (loading) {
    return (
      <div className="flex items-center justify-center py-8 text-sm text-muted-foreground">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
        Cargando créditos…
      </div>
    );
  }

  if (credits.length === 0) {
    return (
      <p className="rounded-xl border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">
        Este deudor no tiene créditos cargados.
      </p>
    );
  }

  return (
    <div className="space-y-2">
      {credits.map((credit) => {
        const rows = installments.filter(
          (installment) => installment.credit_id === credit.id
        );
        const openRows = rows.filter(
          (installment) =>
            installment.status === "pending" || installment.status === "partial"
        );
        const openBalance = openRows.reduce(
          (sum, installment) => sum + installmentBalance(installment),
          0
        );
        const paidTotal = rows.reduce(
          (sum, installment) => sum + (Number(installment.paid_amount) || 0),
          0
        );
        const progress =
          credit.total > 0
            ? Math.min(100, Math.round((paidTotal / credit.total) * 100))
            : 0;
        const next = openRows[0] ?? null;
        const active = selectedCreditId === credit.id;

        return (
          <div
            key={credit.id}
            className={cn(
              "overflow-hidden rounded-xl border bg-card transition-colors",
              active ? "border-primary/40" : "border-border"
            )}
          >
            <button
              type="button"
              onClick={() => onSelectCredit(credit.id)}
              className="w-full px-3 py-2.5 text-left"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-foreground">
                    {credit.folio}
                    {credit.product ? ` · ${credit.product}` : ""}
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    {rows.length} cuota{rows.length === 1 ? "" : "s"} ·{" "}
                    {openRows.length} abierta{openRows.length === 1 ? "" : "s"}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <span className="rounded-full border border-border bg-muted/40 px-2 py-0.5 text-[11px] text-muted-foreground">
                    {labelFor(COLLECTION_CREDIT_STATUSES, credit.status)}
                  </span>
                  <span className="text-sm font-semibold tabular-nums text-foreground">
                    {formatUsd(openBalance)}
                  </span>
                </div>
              </div>

              <div className="mt-2 flex items-center gap-2">
                <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full rounded-full bg-primary"
                    style={{ width: `${progress}%` }}
                  />
                </div>
                <span className="w-9 text-right text-[10px] tabular-nums text-muted-foreground">
                  {progress}%
                </span>
              </div>

              <div className="mt-1.5 flex flex-wrap items-center justify-between gap-1 text-[11px] text-muted-foreground">
                <span>
                  Total {formatUsd(credit.total)} · pagado{" "}
                  {formatUsd(paidTotal)}
                </span>
                {next ? (
                  <span className={cn(isInstallmentOverdue(next) && "text-red-300")}>
                    Cuota {next.number}: {formatUsd(installmentBalance(next))}{" "}
                    · {dueLabel(next.due_date, todayIso())}
                  </span>
                ) : (
                  <span className="text-emerald-300">Crédito al día</span>
                )}
              </div>
            </button>

            {active ? (
              rows.length === 0 ? (
                <p className="border-t border-border px-3 py-3 text-xs text-muted-foreground">
                  Este crédito no tiene cuotas registradas.
                </p>
              ) : (
                <div className="border-t border-border">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead className="h-8 text-[11px]">#</TableHead>
                        <TableHead className="h-8 text-[11px]">Vence</TableHead>
                        <TableHead className="h-8 text-right text-[11px]">
                          Total
                        </TableHead>
                        <TableHead className="h-8 text-right text-[11px]">
                          Saldo
                        </TableHead>
                        <TableHead className="h-8 text-[11px]">Estado</TableHead>
                        <TableHead className="h-8" />
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {rows.map((installment) => {
                        const balance = installmentBalance(installment);
                        const overdue = isInstallmentOverdue(installment);
                        return (
                          <TableRow key={installment.id}>
                            <TableCell className="py-1.5 text-xs tabular-nums">
                              {installment.number}
                            </TableCell>
                            <TableCell className="whitespace-nowrap py-1.5 text-xs">
                              <span
                                className={cn(
                                  overdue && "font-medium text-red-300"
                                )}
                              >
                                {formatDate(installment.due_date)}
                              </span>
                              {overdue ? (
                                <span className="ml-1 text-[10px] text-red-300">
                                  +{daysOverdue(installment.due_date)}d
                                </span>
                              ) : null}
                            </TableCell>
                            <TableCell className="py-1.5 text-right text-xs tabular-nums">
                              {formatUsd(installment.total)}
                            </TableCell>
                            <TableCell className="py-1.5 text-right text-xs font-medium tabular-nums">
                              {formatUsd(balance)}
                            </TableCell>
                            <TableCell className="py-1.5">
                              <StatusChip
                                label={labelFor(
                                  COLLECTION_INSTALLMENT_STATUSES,
                                  installment.status
                                )}
                                tone={INSTALLMENT_STATUS_TONE[installment.status]}
                              />
                            </TableCell>
                            <TableCell className="py-1.5 text-right">
                              {balance > 0 ? (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  className="h-7 px-2 text-[11px]"
                                  onClick={() => onPay(installment)}
                                >
                                  <Wallet className="mr-1 h-3 w-3" />
                                  Pagar
                                </Button>
                              ) : null}
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              )
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

/** Pestaña de historial: promesas y bitácora del deudor. */
function HistoryTab({
  promises,
  acceptances,
  actions,
  outcomeLabels,
  userId,
  resolvingPromiseId,
  isAdmin,
  onResolvePromise,
  onRenegotiatePromise,
}: {
  promises: CollectionPromise[];
  acceptances: CollectionPromiseAcceptance[];
  actions: CollectionAction[];
  outcomeLabels: Map<string, string>;
  userId: string | null;
  resolvingPromiseId: string | null;
  isAdmin: boolean;
  onResolvePromise: (
    promise: CollectionPromise,
    status: PromiseResolution
  ) => Promise<void>;
  onRenegotiatePromise: (promise: CollectionPromise) => void;
}) {
  const acceptanceByPromise = new Map(
    acceptances.map((acceptance) => [acceptance.promise_id, acceptance])
  );
  // 148 — acuerdos que ya fueron reemplazados por uno nuevo.
  const replacedIds = new Set(
    promises
      .map((promise) => promise.renegotiated_from)
      .filter((id): id is string => Boolean(id))
  );
  return (
    <div className="grid gap-3 lg:grid-cols-2">
      <div>
        <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          Promesas de pago
        </p>
        {promises.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border px-3 py-6 text-center text-xs text-muted-foreground">
            Sin promesas registradas.
          </p>
        ) : (
          <ul className="space-y-2">
            {promises.map((promise) => {
              const acceptance = acceptanceByPromise.get(promise.id);
              return (
                <li
                  key={promise.id}
                  className={cn(
                    "flex items-start justify-between gap-3 rounded-lg border px-3 py-2",
                    acceptance
                      ? "border-emerald-500/40 bg-emerald-500/5"
                      : "border-border bg-muted/20"
                  )}
                >
                  <div className="min-w-0">
                    <p className="text-sm font-medium tabular-nums text-foreground">
                      {formatUsd(promise.amount)}
                    </p>
                    <p className="text-[11px] text-muted-foreground">
                      {formatDate(promise.due_date)} ·{" "}
                      {dueLabel(promise.due_date, todayIso())}
                    </p>
                    {acceptance ? (
                      <p className="mt-1 flex flex-wrap items-center gap-1 text-[11px] text-emerald-300">
                        <FileSignature className="size-3 shrink-0" />
                        {acceptance.signer_name} ·{" "}
                        {formatDate(acceptance.accepted_at)} ·{" "}
                        <span className="font-mono">
                          {acceptance.acceptance_code}
                        </span>
                      </p>
                    ) : null}
                    {promise.renegotiated_from ? (
                      <p className="mt-1 text-[11px] text-muted-foreground">
                        Reemplaza un acuerdo anterior.
                      </p>
                    ) : null}
                    {replacedIds.has(promise.id) ? (
                      <p className="mt-1 text-[11px] text-muted-foreground">
                        Renegociada: ya fue reemplazada.
                      </p>
                    ) : null}
                  </div>
                  <div className="flex flex-col items-end gap-1">
                    <StatusChip
                      label={labelFor(
                        COLLECTION_PROMISE_STATUSES,
                        promise.status
                      )}
                      tone={PROMISE_STATUS_TONE[promise.status]}
                    />
                    <PromiseActions
                      status={promise.status}
                      canReopen={isAdmin}
                      pending={resolvingPromiseId === promise.id}
                      onResolve={(status) =>
                        void onResolvePromise(promise, status)
                      }
                      onRenegotiate={
                        canRenegotiatePromise(
                          promise.status,
                          replacedIds.has(promise.id)
                        )
                          ? () => onRenegotiatePromise(promise)
                          : null
                      }
                      className="justify-end"
                    />
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div>
        <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          Bitácora de gestiones
        </p>
        {actions.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border px-3 py-6 text-center text-xs text-muted-foreground">
            Aún no hay gestiones registradas.
          </p>
        ) : (
          <ul className="space-y-2">
            {actions.map((action) => (
              <li
                key={action.id}
                className="rounded-lg border border-border bg-muted/20 px-3 py-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-medium text-foreground">
                    {outcomeLabels.get(action.level1_code) ??
                      action.level1_code}
                    {action.level2_code
                      ? ` · ${
                          outcomeLabels.get(action.level2_code) ??
                          action.level2_code
                        }`
                      : ""}
                  </p>
                  <span className="text-[11px] text-muted-foreground">
                    {formatDateTime(action.created_at)}
                    {action.user_id === userId ? " · Tú" : ""}
                  </span>
                </div>
                {action.notes ? (
                  <p className="mt-1 line-clamp-3 text-xs text-muted-foreground">
                    {action.notes}
                  </p>
                ) : null}
                <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                  <span>{action.channel}</span>
                  {typeof action.call_duration_seconds === "number" ? (
                    <span>{formatDuration(action.call_duration_seconds)}</span>
                  ) : null}
                  {action.call_session_id ? (
                    <span className="inline-flex items-center gap-1 text-emerald-300">
                      <Phone className="h-3 w-3" />
                      llamada vinculada
                    </span>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/** Cifra dentro del bloque del deudor, separada por líneas de 1 px. */
function HeroStat({
  label,
  value,
  hint,
  tone,
}: {
  label: string;
  value: string;
  hint: string;
  tone?: string;
}) {
  return (
    <div className="bg-card px-4 py-3">
      <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
        {label}
      </p>
      <p
        className={cn(
          "mt-1 text-base font-semibold tabular-nums text-foreground",
          tone
        )}
      >
        {value}
      </p>
      <p className="mt-0.5 truncate text-[11px] text-muted-foreground">{hint}</p>
    </div>
  );
}

/**
 * "…" mientras la primera lectura está en curso, "—" si la lectura
 * falló y el número real cuando ya llegó. Nunca un 0 de relleno.
 */
function metricText(value: number | undefined, loading: boolean): string {
  if (value === undefined) return loading ? "…" : "—";
  return String(value);
}

function formatClock(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("es-VE", {
    timeZone: "America/Caracas",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  const first = parts[0]?.[0] ?? "";
  const last = parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? "") : "";
  return `${first}${last}`.toUpperCase();
}

// ------------------------------------------------------------
// Utilidades de presentación
// ------------------------------------------------------------

function daysOverdueFromRow(row: CollectionQueueRow): number {
  return Number(row.days_overdue_max) || 0;
}

function nextRow(
  rows: CollectionQueueRow[],
  currentId: string | null
): CollectionQueueRow | null {
  if (!currentId) return rows[0] ?? null;
  const index = rows.findIndex((row) => row.debtor_id === currentId);
  if (index < 0) return rows[0] ?? null;
  return rows[index + 1] ?? null;
}

function formatDateTime(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("es-VE", {
    timeZone: "America/Caracas",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function formatDuration(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(safe / 60);
  return `${minutes}:${String(safe % 60).padStart(2, "0")}`;
}

