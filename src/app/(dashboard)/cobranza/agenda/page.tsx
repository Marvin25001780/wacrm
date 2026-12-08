"use client";

// ============================================================
// /cobranza/agenda — citas reservadas desde el portal (147).
//
// El deudor elige un turno en su enlace; aquí el equipo ve la
// semana, filtra sus propias llamadas y cierra cada cita. La RPC
// resuelve nombres porque `profiles` bajo RLS solo deja ver el
// perfil propio.
// ============================================================

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import {
  CalendarDays,
  CheckCircle2,
  Clock,
  Loader2,
  PhoneCall,
  UserX,
  XCircle,
} from "lucide-react";

import { EmptyState } from "@/components/dashboard/empty-state";
import { SkeletonCard } from "@/components/dashboard/skeleton";
import { Panel } from "@/components/metrics/panel";
import { Button } from "@/components/ui/button";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import {
  bookingDateKey,
  bookingStatusLabel,
  formatBookingDay,
  formatBookingTime,
} from "@/lib/collections/booking";
import { cn } from "@/lib/utils";
import type { CollectionTeamAgendaRow } from "@/types/collections";

type Scope = "all" | "mine";

const DAY_MS = 86_400_000;

const STATUS_TONE: Record<string, string> = {
  booked: "border-primary/40 bg-primary/10 text-primary",
  completed: "border-emerald-500/40 bg-emerald-500/10 text-emerald-300",
  no_show: "border-amber-500/40 bg-amber-500/10 text-amber-300",
  cancelled: "border-border text-muted-foreground",
};

export default function AgendaPage() {
  const supabase = useMemo(() => createClient(), []);
  const { accountId } = useAuth();

  const [rows, setRows] = useState<CollectionTeamAgendaRow[]>([]);
  const [timezone, setTimezone] = useState("America/Caracas");
  const [scope, setScope] = useState<Scope>("mine");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);

    const now = Date.now();
    const from = new Date(now - DAY_MS).toISOString();
    const to = new Date(now + 8 * DAY_MS).toISOString();

    const [agendaRes, settingsRes] = await Promise.all([
      supabase.rpc("collection_team_agenda", { p_from: from, p_to: to }),
      supabase.from("collection_settings").select("timezone").maybeSingle(),
    ]);

    if (agendaRes.error) {
      // Si la 147 no está aplicada, la página lo dice sin romper.
      setError("La agenda todavía no está habilitada.");
      setRows([]);
      setLoading(false);
      return;
    }

    const settings = settingsRes.data as { timezone?: string } | null;
    if (settings?.timezone) setTimezone(settings.timezone);
    setRows((agendaRes.data ?? []) as CollectionTeamAgendaRow[]);
    setLoading(false);
  }, [supabase]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load, accountId]);

  const visible = useMemo(() => {
    const scoped = rows.filter(
      (row) =>
        (!accountId || row.account_id === accountId) &&
        (scope === "all" || row.is_mine),
    );

    const groups: { date: string; rows: CollectionTeamAgendaRow[] }[] = [];
    for (const row of scoped) {
      const date = bookingDateKey(row.scheduled_at, timezone);
      const last = groups[groups.length - 1];
      if (last && last.date === date) {
        last.rows.push(row);
      } else {
        groups.push({ date, rows: [row] });
      }
    }
    return groups;
  }, [accountId, rows, scope, timezone]);

  async function resolve(
    id: string,
    status: "completed" | "no_show" | "cancelled",
  ) {
    setBusyId(id);
    try {
      const response = await fetch(`/api/cobranza/citas/${id}/resolver`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ status }),
      });
      const json = (await response.json().catch(() => ({}))) as {
        error?: string;
      };
      if (!response.ok) {
        throw new Error(json.error ?? "No se pudo cerrar la cita.");
      }
      toast.success("Cita actualizada");
      await load();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "No se pudo cerrar la cita.",
      );
    } finally {
      setBusyId(null);
    }
  }

  const total = visible.reduce((sum, group) => sum + group.rows.length, 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-foreground">Agenda</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Llamadas que tus deudores reservaron desde el portal para los
            próximos días.
          </p>
        </div>
        <div className="flex gap-1 rounded-lg border border-border bg-muted p-1">
          {(
            [
              ["mine", "Mis llamadas"],
              ["all", "Todas"],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              onClick={() => setScope(value)}
              className={cn(
                "rounded-md px-3 py-1.5 text-xs font-medium transition",
                scope === value
                  ? "bg-background text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {loading ? (
        <div className="space-y-4">
          <SkeletonCard className="h-28" />
          <SkeletonCard className="h-48" />
        </div>
      ) : error ? (
        <Panel title="Agenda" subtitle="Citas desde el portal">
          <EmptyState icon={CalendarDays} title={error} />
        </Panel>
      ) : total === 0 ? (
        <Panel title="Agenda" subtitle="Citas desde el portal">
          <EmptyState
            icon={CalendarDays}
            title={
              scope === "mine"
                ? "No tienes llamadas pedidas"
                : "No hay citas en los próximos días"
            }
          />
        </Panel>
      ) : (
        <div className="space-y-4">
          {visible.map((group) => (
            <Panel
              key={group.date}
              title={formatBookingDay(group.date)}
              subtitle={`${group.rows.length} cita${
                group.rows.length === 1 ? "" : "s"
              }`}
            >
              <div className="space-y-2">
                {group.rows.map((row) => {
                  const open = row.status === "booked";
                  return (
                    <div
                      key={row.id}
                      className={cn(
                        "rounded-lg border p-3",
                        open
                          ? "border-border bg-muted/20"
                          : "border-border/60 opacity-80",
                      )}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="flex items-start gap-3">
                          <span className="mt-0.5 inline-flex min-w-16 items-center gap-1 text-sm font-semibold tabular-nums text-foreground">
                            <Clock className="size-3.5 text-muted-foreground" />
                            {formatBookingTime(row.scheduled_at, timezone)}
                          </span>
                          <div>
                            <Link
                              href={`/cobranza/cartera/${row.debtor_id}`}
                              className="text-sm font-medium text-foreground hover:text-primary"
                            >
                              {row.debtor_name}
                            </Link>
                            <p className="text-xs text-muted-foreground">
                              {row.collector_name ?? "Sin gestor asignado"}
                              <span className="ml-1.5 font-mono">
                                {row.booking_code}
                              </span>
                            </p>
                            {row.debtor_note ? (
                              <p className="mt-1 text-xs text-muted-foreground">
                                «{row.debtor_note}»
                              </p>
                            ) : null}
                          </div>
                        </div>
                        <span
                          className={cn(
                            "inline-flex rounded-md border px-2 py-0.5 text-xs font-medium",
                            STATUS_TONE[row.status] ??
                              "border-border text-muted-foreground",
                          )}
                        >
                          {bookingStatusLabel(row.status)}
                        </span>
                      </div>

                      {open ? (
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            disabled={busyId === row.id}
                            onClick={() => resolve(row.id, "completed")}
                          >
                            {busyId === row.id ? (
                              <Loader2 className="mr-1 size-3.5 animate-spin" />
                            ) : (
                              <CheckCircle2 className="mr-1 size-3.5" />
                            )}
                            Cumplida
                          </Button>
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            disabled={busyId === row.id}
                            onClick={() => resolve(row.id, "no_show")}
                          >
                            <UserX className="mr-1 size-3.5" />
                            No asistió
                          </Button>
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            disabled={busyId === row.id}
                            onClick={() => resolve(row.id, "cancelled")}
                          >
                            <XCircle className="mr-1 size-3.5" />
                            Cancelar
                          </Button>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </Panel>
          ))}
        </div>
      )}

      <p className="flex items-center gap-1.5 px-1 text-xs text-muted-foreground">
        <PhoneCall className="size-3.5" />
        Los turnos son de 30 minutos en la zona del negocio ({timezone}).
      </p>
    </div>
  );
}
