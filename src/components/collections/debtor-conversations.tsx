"use client";

// ============================================================
// Contacto con deudores — métricas de conversación de cobranza.
//
// Replica los indicadores de Analítica general (conversaciones
// activas/nuevas, mensajes enviados/recibidos, horas pico) pero
// acotados a los deudores de la cartera.
//
// Cómo se vincula
//   `collection_debtors.contact_id` cuando la ficha ya está enlazada
//   y, sobre todo, el teléfono: el importador no crea contactos, así
//   que la cartera se cruza contra `contacts.phone` por los últimos
//   10 dígitos (ver `debtor-conversations.ts`).
//
// La carga es independiente del resto de la página para que Analítica
// no espere a este bloque (la cartera puede tener miles de filas).
// ============================================================

import { useCallback, useEffect, useMemo, useState } from "react";
import { Inbox, MessageSquare, Reply, RefreshCw, Send } from "lucide-react";

import { EmptyState } from "@/components/dashboard/empty-state";
import { MetricCard } from "@/components/dashboard/metric-card";
import { Skeleton, SkeletonCard } from "@/components/dashboard/skeleton";
import { Panel } from "@/components/metrics/panel";
import { Heatmap } from "@/components/metrics/heatmap";
import { BarChart } from "@/components/tremor/bar-chart";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/use-auth";
import { createClient } from "@/lib/supabase/client";
import { fetchAllPages } from "@/lib/supabase/fetch-all";
import {
  buildDebtorContactIndex,
  filterDebtorConversations,
  type DebtorConversationRow,
  type DebtorPhoneRow,
} from "@/lib/collections/debtor-conversations";
import {
  aggregateConversations,
  type ConversationsResult,
  type MetricsMessageRow,
} from "@/lib/metrics/conversations";
import {
  dayKeysInRange,
  rangeToIso,
  resolveRange,
  shortDayLabel,
} from "@/lib/metrics/period";

const CONVERSATION_SELECT =
  "id, contact_id, assigned_agent_id, channel, status, created_at, last_message_at, closed_at, close_reason, contact:contacts(phone)";

/** Mismo período que el resto de la analítica de cobranza. */
const PERIOD = "30" as const;

interface LoadState {
  result: ConversationsResult | null;
  debtors: number;
  withPhone: number;
}

export function DebtorConversations() {
  const supabase = createClient();
  const { accountId, profileLoading } = useAuth();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [state, setState] = useState<LoadState>({
    result: null,
    debtors: 0,
    withPhone: 0,
  });

  const load = useCallback(async () => {
    if (!accountId) return;
    setLoading(true);
    setError(null);

    const range = resolveRange(PERIOD);
    const { fromIso, toIsoExclusive } = rangeToIso(range);

    // 1) Teléfonos y contactos de la cartera del negocio activo.
    const debtorRows = await fetchAllPages<DebtorPhoneRow>(
      (from, to) =>
        supabase
          .from("collection_debtors")
          .select("contact_id, phone_primary, phone_secondary")
          .eq("account_id", accountId)
          .order("id", { ascending: true })
          .range(from, to),
      { maxRows: 20_000 },
    );

    if (debtorRows.error) {
      setError("No se pudo leer la cartera para cruzar los teléfonos.");
      setLoading(false);
      return;
    }

    const index = buildDebtorContactIndex(debtorRows.rows);

    // 2) Conversaciones del período: activas por último mensaje y
    //    nuevas por fecha de creación, como en Analítica general.
    const [activeRes, createdRes] = await Promise.all([
      supabase
        .from("conversations")
        .select(CONVERSATION_SELECT)
        .eq("account_id", accountId)
        .gte("last_message_at", fromIso)
        .lt("last_message_at", toIsoExclusive)
        .limit(20_000),
      supabase
        .from("conversations")
        .select(CONVERSATION_SELECT)
        .eq("account_id", accountId)
        .gte("created_at", fromIso)
        .lt("created_at", toIsoExclusive)
        .limit(20_000),
    ]);

    if (activeRes.error || createdRes.error) {
      setError(
        activeRes.error?.message ??
          createdRes.error?.message ??
          "No se pudieron leer las conversaciones.",
      );
      setLoading(false);
      return;
    }

    const byId = new Map<string, DebtorConversationRow>();
    for (const row of [
      ...((activeRes.data ?? []) as unknown as DebtorConversationRow[]),
      ...((createdRes.data ?? []) as unknown as DebtorConversationRow[]),
    ]) {
      byId.set(row.id, row);
    }

    const conversations = filterDebtorConversations(
      [...byId.values()],
      index,
    );

    // 3) Mensajes del período. Se acotan a las conversaciones de
    //    deudores en memoria porque `messages` no tiene account_id y
    //    una lista de mil UUID en la URL no es viable.
    const allowed = new Set(conversations.map((c) => c.id));
    let messages: MetricsMessageRow[] = [];

    if (allowed.size > 0) {
      const messageRes = await supabase
        .from("messages")
        .select("conversation_id, sender_type, sender_id, channel, created_at")
        .gte("created_at", fromIso)
        .lt("created_at", toIsoExclusive)
        .order("created_at", { ascending: true })
        .limit(20_000);

      if (messageRes.error) {
        setError(messageRes.error.message);
        setLoading(false);
        return;
      }

      messages = (
        (messageRes.data ?? []) as unknown as MetricsMessageRow[]
      ).filter((m) => allowed.has(m.conversation_id));
    }

    setState({
      result: aggregateConversations(
        conversations,
        messages,
        [],
        dayKeysInRange(range),
      ),
      debtors: index.debtors,
      withPhone: index.withPhone,
    });
    setLoading(false);
  }, [supabase, accountId]);

  useEffect(() => {
    if (profileLoading) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [profileLoading, load]);

  const charts = useMemo(() => {
    const series = state.result?.series ?? [];
    return {
      active: series.map((p) => ({
        day: shortDayLabel(p.day),
        Activas: p.active,
      })),
      created: series.map((p) => ({
        day: shortDayLabel(p.day),
        Nuevas: p.created,
      })),
      messages: series.map((p) => ({
        day: shortDayLabel(p.day),
        Enviados: p.sent,
        Recibidos: p.received,
      })),
    };
  }, [state.result]);

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <SkeletonCard key={i} />
          ))}
        </div>
        <Skeleton className="h-56" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-destructive/30 bg-destructive/5 p-4">
        <p className="min-w-48 flex-1 text-sm text-foreground">{error}</p>
        <Button type="button" variant="outline" size="sm" onClick={load}>
          <RefreshCw className="mr-2 h-4 w-4" />
          Reintentar
        </Button>
      </div>
    );
  }

  const result = state.result;
  const totals = result?.totals ?? {
    active: 0,
    created: 0,
    sent: 0,
    received: 0,
  };
  const noTraffic =
    totals.active + totals.created + totals.sent + totals.received === 0;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-foreground">
            Contacto con deudores
          </h2>
          <p className="text-sm text-muted-foreground">
            Conversaciones y mensajes de la bandeja cruzados contra la cartera
            (últimos 30 días).
          </p>
        </div>
        <p className="text-xs text-muted-foreground">
          {state.withPhone.toLocaleString("es-ES")} de{" "}
          {state.debtors.toLocaleString("es-ES")} deudores con teléfono
          comparable
        </p>
      </div>

      {state.debtors === 0 ? (
        <div className="rounded-xl border border-border bg-card p-6">
          <EmptyState
            icon={Inbox}
            title="La cartera no tiene deudores"
            hint="Importa la cartera para cruzar sus teléfonos con la bandeja."
          />
        </div>
      ) : state.withPhone === 0 ? (
        <div className="rounded-xl border border-border bg-card p-6">
          <EmptyState
            icon={Inbox}
            title="Los deudores no tienen teléfono"
            hint="Sin teléfono no se puede vincular una conversación. Revisa la columna de teléfono en la importación."
          />
        </div>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <MetricCard
              title="Conversaciones con deudores"
              value={totals.active.toLocaleString("es-ES")}
              icon={Inbox}
              subtitle="Con mensajes en el período"
            />
            <MetricCard
              title="Nuevas de cobranza"
              value={totals.created.toLocaleString("es-ES")}
              icon={MessageSquare}
              subtitle="Iniciadas en el período"
            />
            <MetricCard
              title="Mensajes enviados"
              value={totals.sent.toLocaleString("es-ES")}
              icon={Send}
              subtitle="Salientes a deudores"
            />
            <MetricCard
              title="Mensajes recibidos"
              value={totals.received.toLocaleString("es-ES")}
              icon={Reply}
              subtitle="Respuestas de deudores"
            />
          </div>

          {noTraffic ? (
            <div className="rounded-xl border border-border bg-card p-6">
              <EmptyState
                icon={Inbox}
                title="Sin conversaciones de deudores en 30 días"
                hint="Ningún teléfono de la cartera coincide con conversaciones de la bandeja en el período. Si todavía no has escrito a los deudores desde la bandeja, este bloque se llenará cuando lo hagas."
              />
            </div>
          ) : (
            <>
              <div className="grid gap-4 lg:grid-cols-2">
                <Panel
                  title="Conversaciones activas"
                  subtitle="Hilos con mensajes por día"
                >
                  <BarChart
                    data={charts.active}
                    index="day"
                    categories={["Activas"]}
                    colors={["emerald"]}
                    valueFormatter={(v) => v.toLocaleString("es-ES")}
                    yAxisWidth={40}
                    allowDecimals={false}
                    className="h-[220px]"
                  />
                </Panel>
                <Panel
                  title="Nuevas conversaciones"
                  subtitle="Iniciadas por deudores o por el equipo"
                >
                  <BarChart
                    data={charts.created}
                    index="day"
                    categories={["Nuevas"]}
                    colors={["blue"]}
                    valueFormatter={(v) => v.toLocaleString("es-ES")}
                    yAxisWidth={40}
                    allowDecimals={false}
                    className="h-[220px]"
                  />
                </Panel>
              </div>

              <Panel
                title="Mensajes enviados vs recibidos"
                subtitle={`Volumen diario · ${(
                  totals.sent + totals.received
                ).toLocaleString("es-ES")} mensajes`}
              >
                <BarChart
                  data={charts.messages}
                  index="day"
                  categories={["Enviados", "Recibidos"]}
                  colors={["blue", "violet"]}
                  type="stacked"
                  valueFormatter={(v) => v.toLocaleString("es-ES")}
                  yAxisWidth={44}
                  allowDecimals={false}
                  className="h-[220px]"
                />
              </Panel>

              <div className="grid gap-4 lg:grid-cols-2">
                <Panel
                  title="Horas pico — entrantes"
                  subtitle="Respuestas de deudores por día y hora"
                  bodyClassName="overflow-x-auto"
                >
                  <Heatmap
                    matrix={result?.heatmapIncoming ?? []}
                    rgb={[16, 185, 129]}
                  />
                </Panel>
                <Panel
                  title="Horas pico — salientes"
                  subtitle="Mensajes del equipo por día y hora"
                  bodyClassName="overflow-x-auto"
                >
                  <Heatmap
                    matrix={result?.heatmapOutgoing ?? []}
                    rgb={[139, 92, 246]}
                  />
                </Panel>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
