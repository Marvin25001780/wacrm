"use client";

// ============================================================
// Mesa de ayuda — detalle del ticket (migración 149).
// Ficha a la derecha (estado, prioridad, responsable) e hilo de
// mensajes/notas internas a la izquierda.
// ============================================================

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { toast } from "sonner";
import { format, formatDistanceToNow } from "date-fns";
import { es } from "date-fns/locale";
import {
  SUPPORT_PRIORITIES,
  SUPPORT_STATUSES,
  supportPriorityLabel,
  supportPriorityStyle,
  supportStatusLabel,
  supportStatusStyle,
  ticketReference,
  type SupportTicket,
  type SupportTicketMessage,
  type SupportTicketPriority,
  type SupportTicketStatus,
} from "@/types/support";
import { buttonVariants } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { GatedButton } from "@/components/ui/gated-button";
import { useCan } from "@/hooks/use-can";
import {
  ArrowLeft,
  Building2,
  CheckCircle2,
  ExternalLink,
  IdCard,
  Loader2,
  Lock,
  Mail,
  Phone,
  Send,
  User,
} from "lucide-react";

type TicketDetail = SupportTicket & {
  contact?: {
    id: string;
    name: string | null;
    email: string | null;
    phone: string | null;
    document: string | null;
  } | null;
  assignee?: { id: string; full_name: string | null } | null;
};

const selectClass =
  "h-9 w-full rounded-lg border border-border bg-card px-2.5 text-sm text-foreground outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-60";

export default function SupportTicketPage() {
  const params = useParams<{ id: string }>();
  const ticketId = params?.id;
  const supabase = createClient();
  const canAct = useCan("send-messages");

  const [ticket, setTicket] = useState<TicketDetail | null>(null);
  const [messages, setMessages] = useState<SupportTicketMessage[]>([]);
  const [authorNames, setAuthorNames] = useState<Record<string, string>>({});
  const [profiles, setProfiles] = useState<{ id: string; full_name: string | null }[]>(
    [],
  );
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [savingField, setSavingField] = useState<string | null>(null);

  const [body, setBody] = useState("");
  const [internal, setInternal] = useState(false);
  const [sending, setSending] = useState(false);

  const fetchSeq = useRef(0);

  const fetchTicket = useCallback(async () => {
    if (!ticketId) return;
    const seq = ++fetchSeq.current;

    const [ticketRes, messagesRes, profilesRes] = await Promise.all([
      supabase
        .from("support_tickets")
        .select(
          "*, contact:contacts(id, name, email, phone, document), assignee:profiles(id, full_name)",
        )
        .eq("id", ticketId)
        .maybeSingle(),
      supabase
        .from("support_ticket_messages")
        .select("*")
        .eq("ticket_id", ticketId)
        .order("created_at", { ascending: true }),
      supabase.from("profiles").select("id, user_id, full_name"),
    ]);

    if (seq !== fetchSeq.current) return;

    if (ticketRes.error) {
      console.error("[soporte] ticket fetch error:", ticketRes.error);
      toast.error("No se pudo cargar el ticket.");
      setLoading(false);
      return;
    }

    if (!ticketRes.data) {
      setNotFound(true);
      setLoading(false);
      return;
    }

    setTicket(ticketRes.data as unknown as TicketDetail);
    setMessages((messagesRes.data ?? []) as SupportTicketMessage[]);

    if (profilesRes.data) {
      const list = profilesRes.data as {
        id: string;
        user_id: string;
        full_name: string | null;
      }[];
      setProfiles(list);
      const names: Record<string, string> = {};
      for (const p of list) {
        names[p.user_id] = p.full_name || "Sin nombre";
      }
      setAuthorNames(names);
    }

    setLoading(false);
  }, [supabase, ticketId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    fetchTicket();
  }, [fetchTicket]);

  async function patchTicket(
    patch: Partial<
      Pick<
        SupportTicket,
        "status" | "priority" | "assignee_id" | "category"
      >
    >,
    field: string,
  ) {
    if (!ticket) return;
    setSavingField(field);
    const { error } = await supabase
      .from("support_tickets")
      .update(patch)
      .eq("id", ticket.id);
    setSavingField(null);

    if (error) {
      console.error("[soporte] update error:", error);
      toast.error("No se pudo actualizar el ticket.");
      return;
    }

    setTicket((prev) => (prev ? { ...prev, ...patch } : prev));
    toast.success("Ticket actualizado");
  }

  async function handleSend(e: React.FormEvent) {
    e.preventDefault();
    if (!ticket || !body.trim()) return;

    setSending(true);
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (!session?.user) throw new Error("No autenticado");

      const { error } = await supabase.from("support_ticket_messages").insert({
        account_id: ticket.account_id,
        ticket_id: ticket.id,
        author_id: session.user.id,
        body: body.trim(),
        is_internal: internal,
      });
      if (error) throw error;

      setBody("");
      setInternal(false);
      await fetchTicket();
    } catch (err) {
      console.error("[soporte] message error:", err);
      toast.error(
        err instanceof Error ? err.message : "No se pudo enviar el mensaje.",
      );
    } finally {
      setSending(false);
    }
  }

  const sortedProfiles = useMemo(
    () =>
      [...profiles].sort((a, b) =>
        (a.full_name ?? "").localeCompare(b.full_name ?? "", "es"),
      ),
    [profiles],
  );

  if (loading) {
    return (
      <div className="flex items-center justify-center py-24">
        <Loader2 className="size-6 animate-spin text-primary" />
      </div>
    );
  }

  if (notFound || !ticket) {
    return (
      <div className="space-y-4 py-16 text-center">
        <p className="text-lg font-medium text-foreground">
          Ticket no encontrado
        </p>
        <p className="text-sm text-muted-foreground">
          Puede que se haya eliminado o que pertenezca a otro negocio.
        </p>
        <Link
          href="/soporte"
          className={buttonVariants({ variant: "outline" })}
        >
          <ArrowLeft className="size-4" />
          Volver a la mesa de ayuda
        </Link>
      </div>
    );
  }

  const requester =
    ticket.requester_name ||
    ticket.contact?.name ||
    ticket.requester_email ||
    ticket.requester_phone ||
    "Sin solicitante";

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3">
        <Link
          href="/soporte"
          className="inline-flex w-fit items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-4" />
          Mesa de ayuda
        </Link>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <p className="font-mono text-xs text-muted-foreground">
              {ticketReference(ticket.ticket_number)}
            </p>
            <h1 className="mt-1 break-words text-2xl font-bold text-foreground">
              {ticket.subject}
            </h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Creado{" "}
              {formatDistanceToNow(new Date(ticket.created_at), {
                addSuffix: true,
                locale: es,
              })}
              {ticket.category ? ` · ${ticket.category}` : ""}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center rounded-full border px-2.5 py-1 text-xs font-medium ${supportPriorityStyle(
                ticket.priority,
              )}`}
            >
              {supportPriorityLabel(ticket.priority)}
            </span>
            <span
              className={`inline-flex items-center rounded-full border px-2.5 py-1 text-xs font-medium ${supportStatusStyle(
                ticket.status,
              )}`}
            >
              {supportStatusLabel(ticket.status)}
            </span>
          </div>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        {/* Hilo */}
        <div className="space-y-5">
          {ticket.description && (
            <div className="rounded-lg border border-border bg-card p-4">
              <p className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                Descripción
              </p>
              <p className="whitespace-pre-wrap text-sm text-foreground">
                {ticket.description}
              </p>
            </div>
          )}

          <div className="space-y-3">
            {messages.length === 0 ? (
              <p className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
                Todavía no hay mensajes en este ticket.
              </p>
            ) : (
              messages.map((msg) => (
                <div
                  key={msg.id}
                  className={`rounded-lg border p-3 ${
                    msg.is_internal
                      ? "border-amber-500/40 bg-amber-500/5"
                      : "border-border bg-card"
                  }`}
                >
                  <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-sm font-medium text-foreground">
                      {msg.is_internal && (
                        <Lock className="size-3.5 text-warning" />
                      )}
                      {msg.author_id
                        ? authorNames[msg.author_id] || "Usuario"
                        : "Sistema"}
                      {msg.is_internal && (
                        <span className="text-xs font-normal text-warning">
                          Nota interna
                        </span>
                      )}
                    </span>
                    <span
                      className="text-xs text-muted-foreground"
                      title={format(new Date(msg.created_at), "PPpp", {
                        locale: es,
                      })}
                    >
                      {formatDistanceToNow(new Date(msg.created_at), {
                        addSuffix: true,
                        locale: es,
                      })}
                    </span>
                  </div>
                  <p className="whitespace-pre-wrap text-sm text-foreground">
                    {msg.body}
                  </p>
                </div>
              ))
            )}
          </div>

          <form
            onSubmit={handleSend}
            className="space-y-3 rounded-lg border border-border bg-card p-4"
          >
            <Textarea
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder={
                internal
                  ? "Nota interna: solo la ve el equipo..."
                  : "Responder al solicitante..."
              }
              rows={4}
              maxLength={8000}
              disabled={!canAct}
              className="bg-muted border-border text-foreground placeholder:text-muted-foreground"
            />
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <label className="flex cursor-pointer items-center gap-2 text-sm text-muted-foreground">
                <input
                  type="checkbox"
                  checked={internal}
                  onChange={(e) => setInternal(e.target.checked)}
                  disabled={!canAct}
                  className="size-4 rounded border-border accent-primary"
                />
                Nota interna (no se comparte)
              </label>
              <GatedButton
                type="submit"
                canAct={canAct && body.trim().length > 0}
                gateReason="responder tickets"
                disabled={sending}
                className="bg-primary hover:bg-primary/90 text-primary-foreground"
              >
                {sending ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <Send className="size-4" />
                )}
                {internal ? "Guardar nota" : "Enviar respuesta"}
              </GatedButton>
            </div>
          </form>
        </div>

        {/* Ficha */}
        <aside className="space-y-4">
          <div className="space-y-4 rounded-lg border border-border bg-card p-4">
            <div className="space-y-2">
              <label
                htmlFor="ticket-status"
                className="text-xs font-medium uppercase tracking-wide text-muted-foreground"
              >
                Estado
              </label>
              <select
                id="ticket-status"
                value={ticket.status}
                disabled={!canAct || savingField === "status"}
                onChange={(e) =>
                  patchTicket(
                    { status: e.target.value as SupportTicketStatus },
                    "status",
                  )
                }
                className={selectClass}
              >
                {SUPPORT_STATUSES.map((s) => (
                  <option key={s.value} value={s.value}>
                    {s.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-2">
              <label
                htmlFor="ticket-priority"
                className="text-xs font-medium uppercase tracking-wide text-muted-foreground"
              >
                Prioridad
              </label>
              <select
                id="ticket-priority"
                value={ticket.priority}
                disabled={!canAct || savingField === "priority"}
                onChange={(e) =>
                  patchTicket(
                    { priority: e.target.value as SupportTicketPriority },
                    "priority",
                  )
                }
                className={selectClass}
              >
                {SUPPORT_PRIORITIES.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-2">
              <label
                htmlFor="ticket-assignee"
                className="text-xs font-medium uppercase tracking-wide text-muted-foreground"
              >
                Responsable
              </label>
              <select
                id="ticket-assignee"
                value={ticket.assignee_id ?? ""}
                disabled={!canAct || savingField === "assignee_id"}
                onChange={(e) =>
                  patchTicket(
                    { assignee_id: e.target.value || null },
                    "assignee_id",
                  )
                }
                className={selectClass}
              >
                <option value="">Sin asignar</option>
                {sortedProfiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.full_name || "Sin nombre"}
                  </option>
                ))}
              </select>
            </div>

            {ticket.status === "resolved" || ticket.status === "closed" ? (
              <div className="flex items-center gap-2 rounded-md bg-success/10 px-2.5 py-2 text-xs text-success">
                <CheckCircle2 className="size-4" />
                {ticket.status === "resolved"
                  ? `Resuelto ${ticket.resolved_at ? formatDistanceToNow(new Date(ticket.resolved_at), { addSuffix: true, locale: es }) : ""}`
                  : `Cerrado ${ticket.closed_at ? formatDistanceToNow(new Date(ticket.closed_at), { addSuffix: true, locale: es }) : ""}`}
              </div>
            ) : null}
          </div>

          <div className="space-y-3 rounded-lg border border-border bg-card p-4">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              Solicitante
            </p>
            <div className="flex items-center gap-2 text-sm text-foreground">
              <User className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 break-words">{requester}</span>
            </div>
            {ticket.requester_email && (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Mail className="size-4 shrink-0" />
                <span className="min-w-0 break-all">
                  {ticket.requester_email}
                </span>
              </div>
            )}
            {ticket.requester_phone && (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Phone className="size-4 shrink-0" />
                <span>{ticket.requester_phone}</span>
              </div>
            )}
            {(ticket.requester_document || ticket.contact?.document) && (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <IdCard className="size-4 shrink-0" />
                <span>{ticket.requester_document || ticket.contact?.document}</span>
              </div>
            )}
            {ticket.contact && (
              <Link
                href={`/contacts`}
                className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
              >
                <ExternalLink className="size-3.5" />
                Ver en contactos
              </Link>
            )}
            {ticket.organization_id && (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Building2 className="size-4 shrink-0" />
                <span>Empresa vinculada</span>
              </div>
            )}
          </div>

          <div className="space-y-1.5 rounded-lg border border-border bg-card p-4 text-xs text-muted-foreground">
            <p>
              Actualizado{" "}
              {formatDistanceToNow(new Date(ticket.updated_at), {
                addSuffix: true,
                locale: es,
              })}
            </p>
            <p>
              Última actividad{" "}
              {formatDistanceToNow(new Date(ticket.last_message_at), {
                addSuffix: true,
                locale: es,
              })}
            </p>
          </div>
        </aside>
      </div>
    </div>
  );
}
