"use client";

// ============================================================
// Mesa de ayuda — bandeja de tickets (migración 149).
// Lista con búsqueda, filtro por estado y prioridad, y alta de
// tickets. RLS por cuenta; cada ticket puede ir con o sin contacto.
// ============================================================

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { toast } from "sonner";
import { formatDistanceToNow } from "date-fns";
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
  type SupportTicketPriority,
  type SupportTicketStatus,
} from "@/types/support";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  TicketForm,
  type TicketContactOption,
  type TicketProfileOption,
} from "@/components/support/ticket-form";
import { GatedButton } from "@/components/ui/gated-button";
import { useCan } from "@/hooks/use-can";
import { useAuth } from "@/hooks/use-auth";
import {
  ChevronLeft,
  ChevronRight,
  LifeBuoy,
  Loader2,
  Plus,
  Search,
} from "lucide-react";

const PAGE_SIZE = 25;

type TicketRow = SupportTicket & {
  contact?: { id: string; name: string | null } | null;
  assignee?: { id: string; full_name: string | null } | null;
};

const statusFilterOptions: { value: "all" | SupportTicketStatus; label: string }[] =
  [
    { value: "all", label: "Todos" },
    ...SUPPORT_STATUSES.map((s) => ({ value: s.value, label: s.label })),
  ];

export default function SupportPage() {
  const supabase = createClient();
  const router = useRouter();
  const { accountId } = useAuth();
  const canCreate = useCan("create-record");

  const [tickets, setTickets] = useState<TicketRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | SupportTicketStatus>(
    "all",
  );
  const [priorityFilter, setPriorityFilter] = useState<
    "all" | SupportTicketPriority
  >("all");
  const [page, setPage] = useState(0);
  const [totalCount, setTotalCount] = useState(0);

  const [contacts, setContacts] = useState<TicketContactOption[]>([]);
  const [profiles, setProfiles] = useState<TicketProfileOption[]>([]);
  const [formOpen, setFormOpen] = useState(false);

  const fetchSeq = useRef(0);

  const fetchTickets = useCallback(async () => {
    const seq = ++fetchSeq.current;
    setLoading(true);

    const from = page * PAGE_SIZE;
    const to = from + PAGE_SIZE - 1;
    const term = search.trim();

    let query = supabase
      .from("support_tickets")
      .select(
        "*, contact:contacts(id, name), assignee:profiles(id, full_name)",
        { count: "exact" },
      )
      .order("last_message_at", { ascending: false })
      .range(from, to);

    if (statusFilter !== "all") query = query.eq("status", statusFilter);
    if (priorityFilter !== "all") query = query.eq("priority", priorityFilter);
    if (term) {
      query = query.or(
        `subject.ilike.%${term}%,requester_name.ilike.%${term}%,requester_email.ilike.%${term}%,requester_document.ilike.%${term}%,category.ilike.%${term}%`,
      );
    }

    const { data, count, error } = await query;
    if (seq !== fetchSeq.current) return;

    if (error) {
      console.error("[soporte] fetch error:", error);
      toast.error("No se pudieron cargar los tickets.");
      setLoading(false);
      return;
    }

    setTickets((data ?? []) as unknown as TicketRow[]);
    setTotalCount(count ?? 0);
    setLoading(false);
  }, [supabase, page, search, statusFilter, priorityFilter]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    fetchTickets();
  }, [fetchTickets]);

  const fetchFormOptions = useCallback(async () => {
    const [contactsRes, profilesRes] = await Promise.all([
      supabase
        .from("contacts")
        .select("id, name, email, phone, document")
        .order("name", { ascending: true })
        .limit(500),
      supabase
        .from("profiles")
        .select("id, full_name")
        .order("full_name", { ascending: true }),
    ]);
    if (contactsRes.data) {
      setContacts(contactsRes.data as TicketContactOption[]);
    }
    if (profilesRes.data) {
      setProfiles(profilesRes.data as TicketProfileOption[]);
    }
  }, [supabase]);

  async function openNewTicket() {
    await fetchFormOptions();
    setFormOpen(true);
  }

  const totalPages = Math.ceil(totalCount / PAGE_SIZE);
  const hasNext = page < totalPages - 1;
  const hasPrev = page > 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Tickets de soporte</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Casos del módulo ATC con responsable, prioridad y seguimiento.
            {totalCount > 0 &&
              ` ${totalCount} ticket${totalCount === 1 ? "" : "s"} en total.`}
          </p>
        </div>
        <GatedButton
          canAct={canCreate}
          gateReason="crear tickets"
          onClick={openNewTicket}
          className="bg-primary hover:bg-primary/90 text-primary-foreground"
        >
          <Plus className="size-4" />
          Nuevo ticket
        </GatedButton>
      </div>

      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="relative w-full max-w-sm">
          <Search className="absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(0);
            }}
            placeholder="Buscar por asunto, solicitante o categoría..."
            className="bg-card border-border pl-8 text-foreground placeholder:text-muted-foreground"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap items-center gap-1">
            {statusFilterOptions.map((s) => (
              <Button
                key={s.value}
                variant={statusFilter === s.value ? "secondary" : "ghost"}
                size="sm"
                onClick={() => {
                  setStatusFilter(s.value);
                  setPage(0);
                }}
                className="text-muted-foreground hover:text-foreground"
              >
                {s.label}
              </Button>
            ))}
          </div>
          <select
            value={priorityFilter}
            onChange={(e) => {
              setPriorityFilter(e.target.value as "all" | SupportTicketPriority);
              setPage(0);
            }}
            className="h-8 rounded-lg border border-border bg-card px-2.5 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <option value="all">Toda prioridad</option>
            {SUPPORT_PRIORITIES.map((p) => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="overflow-hidden rounded-lg border border-border">
        <Table>
          <TableHeader>
            <TableRow className="border-border hover:bg-transparent">
              <TableHead className="text-muted-foreground">Ticket</TableHead>
              <TableHead className="hidden text-muted-foreground md:table-cell">
                Solicitante
              </TableHead>
              <TableHead className="hidden text-muted-foreground lg:table-cell">
                Asignado
              </TableHead>
              <TableHead className="text-muted-foreground">Prioridad</TableHead>
              <TableHead className="text-muted-foreground">Estado</TableHead>
              <TableHead className="hidden text-right text-muted-foreground sm:table-cell">
                Actividad
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading ? (
              <TableRow className="border-border">
                <TableCell colSpan={6} className="py-12 text-center">
                  <div className="flex flex-col items-center gap-2">
                    <Loader2 className="size-6 animate-spin text-primary" />
                    <p className="text-sm text-muted-foreground">
                      Cargando tickets...
                    </p>
                  </div>
                </TableCell>
              </TableRow>
            ) : tickets.length === 0 ? (
              <TableRow className="border-border">
                <TableCell colSpan={6} className="py-12 text-center">
                  <div className="flex flex-col items-center gap-2">
                    <LifeBuoy className="size-8 text-muted-foreground" />
                    <p className="text-sm text-muted-foreground">
                      {search || statusFilter !== "all" || priorityFilter !== "all"
                        ? "No hay tickets con esos filtros."
                        : "Todavía no hay tickets. Cree el primero."}
                    </p>
                  </div>
                </TableCell>
              </TableRow>
            ) : (
              tickets.map((ticket) => {
                const requester =
                  ticket.requester_name ||
                  ticket.contact?.name ||
                  ticket.requester_email ||
                  ticket.requester_phone ||
                  "Sin solicitante";
                return (
                  <TableRow
                    key={ticket.id}
                    onClick={() => router.push(`/soporte/${ticket.id}`)}
                    className="cursor-pointer border-border hover:bg-muted/50"
                  >
                    <TableCell>
                      <div className="flex flex-col gap-0.5">
                        <span className="text-xs font-mono text-muted-foreground">
                          {ticketReference(ticket.ticket_number)}
                        </span>
                        <span className="font-medium text-foreground">
                          {ticket.subject}
                        </span>
                        {ticket.category && (
                          <span className="text-xs text-muted-foreground">
                            {ticket.category}
                          </span>
                        )}
                      </div>
                    </TableCell>
                    <TableCell className="hidden text-muted-foreground md:table-cell">
                      {requester}
                    </TableCell>
                    <TableCell className="hidden text-muted-foreground lg:table-cell">
                      {ticket.assignee?.full_name || "Sin asignar"}
                    </TableCell>
                    <TableCell>
                      <span
                        className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium ${supportPriorityStyle(
                          ticket.priority,
                        )}`}
                      >
                        {supportPriorityLabel(ticket.priority)}
                      </span>
                    </TableCell>
                    <TableCell>
                      <span
                        className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium ${supportStatusStyle(
                          ticket.status,
                        )}`}
                      >
                        {supportStatusLabel(ticket.status)}
                      </span>
                    </TableCell>
                    <TableCell className="hidden text-right text-sm text-muted-foreground sm:table-cell">
                      {formatDistanceToNow(new Date(ticket.last_message_at), {
                        addSuffix: true,
                        locale: es,
                      })}
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </div>

      {totalPages > 1 && (
        <div className="flex items-center justify-between text-sm text-muted-foreground">
          <span>
            Página {page + 1} de {totalPages}
          </span>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={!hasPrev}
              onClick={() => setPage((p) => Math.max(0, p - 1))}
              className="border-border"
            >
              <ChevronLeft className="size-4" />
              Anterior
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={!hasNext}
              onClick={() => setPage((p) => p + 1)}
              className="border-border"
            >
              Siguiente
              <ChevronRight className="size-4" />
            </Button>
          </div>
        </div>
      )}

      <TicketForm
        open={formOpen}
        onOpenChange={setFormOpen}
        contacts={contacts}
        profiles={profiles}
        onSaved={fetchTickets}
      />
      {!accountId && !loading && (
        <p className="text-xs text-destructive">
          Su perfil no está vinculado a una cuenta; no se pueden crear tickets.
        </p>
      )}
    </div>
  );
}
