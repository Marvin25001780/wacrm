"use client";

// ============================================================
// TicketForm — alta y edición de tickets de la mesa de ayuda (149).
// Sigue el patrón de LeadForm: dialog + cliente Supabase + RLS.
// ============================================================

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { toast } from "sonner";
import {
  SUPPORT_PRIORITIES,
  type SupportTicket,
  type SupportTicketPriority,
} from "@/types/support";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Loader2 } from "lucide-react";

export interface TicketContactOption {
  id: string;
  name: string | null;
  email: string | null;
  phone: string | null;
  document?: string | null;
}

export interface TicketProfileOption {
  id: string;
  full_name: string | null;
}

interface TicketFormProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  ticket?: SupportTicket | null;
  contacts: TicketContactOption[];
  profiles: TicketProfileOption[];
  /** Contacto preseleccionado al abrir desde su ficha. */
  initialContact?: TicketContactOption | null;
  onSaved: () => void;
}

const selectClass =
  "h-8 w-full min-w-0 rounded-lg border border-border bg-muted px-2.5 py-1 text-base text-foreground transition-colors outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 md:text-sm";

export function TicketForm({
  open,
  onOpenChange,
  ticket,
  contacts,
  profiles,
  initialContact,
  onSaved,
}: TicketFormProps) {
  const supabase = createClient();
  const { accountId } = useAuth();
  const isEdit = !!ticket;

  const [subject, setSubject] = useState("");
  const [description, setDescription] = useState("");
  const [contactId, setContactId] = useState("");
  const [requesterName, setRequesterName] = useState("");
  const [requesterEmail, setRequesterEmail] = useState("");
  const [requesterPhone, setRequesterPhone] = useState("");
  const [requesterDocument, setRequesterDocument] = useState("");
  const [category, setCategory] = useState("");
  const [priority, setPriority] = useState<SupportTicketPriority>("normal");
  const [assigneeId, setAssigneeId] = useState("");
  const [saving, setSaving] = useState(false);

  /* eslint-disable react-hooks/set-state-in-effect -- el diálogo se abre
     con otro ticket y hay que re-hidratar los campos; es un formulario
     controlado, sin estado derivable. */
  useEffect(() => {
    if (!open) return;
    setSubject(ticket?.subject ?? "");
    setDescription(ticket?.description ?? "");
    setContactId(ticket?.contact_id ?? initialContact?.id ?? "");
    setRequesterName(
      ticket?.requester_name ?? initialContact?.name ?? "",
    );
    setRequesterEmail(
      ticket?.requester_email ?? initialContact?.email ?? "",
    );
    setRequesterPhone(
      ticket?.requester_phone ?? initialContact?.phone ?? "",
    );
    setRequesterDocument(
      ticket?.requester_document ?? initialContact?.document ?? "",
    );
    setCategory(ticket?.category ?? "");
    setPriority(ticket?.priority ?? "normal");
    setAssigneeId(ticket?.assignee_id ?? "");
  }, [open, ticket, initialContact]);
  /* eslint-enable react-hooks/set-state-in-effect */

  function handleContactChange(value: string) {
    setContactId(value);
    const contact = contacts.find((c) => c.id === value);
    if (contact) {
      setRequesterName(contact.name ?? "");
      setRequesterEmail(contact.email ?? "");
      setRequesterPhone(contact.phone ?? "");
      setRequesterDocument(contact.document ?? "");
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();

    if (subject.trim().length < 2) {
      toast.error("Escriba el asunto del ticket.");
      return;
    }
    if (!contactId && !requesterName.trim()) {
      toast.error("Elija un contacto o escriba el nombre del solicitante.");
      return;
    }
    if (!accountId) {
      toast.error("Su perfil no está vinculado a una cuenta.");
      return;
    }

    setSaving(true);
    try {
      const payload = {
        subject: subject.trim(),
        description: description.trim() || null,
        priority,
        category: category.trim() || null,
        contact_id: contactId || null,
        requester_name: requesterName.trim() || null,
        requester_email: requesterEmail.trim() || null,
        requester_phone: requesterPhone.trim() || null,
        requester_document: requesterDocument.trim() || null,
        assignee_id: assigneeId || null,
      };

      if (isEdit && ticket) {
        const { error } = await supabase
          .from("support_tickets")
          .update(payload)
          .eq("id", ticket.id);
        if (error) throw error;
      } else {
        const {
          data: { session },
        } = await supabase.auth.getSession();
        if (!session?.user) throw new Error("No autenticado");

        const { error } = await supabase.from("support_tickets").insert({
          ...payload,
          account_id: accountId,
          created_by: session.user.id,
        });
        if (error) throw error;
      }

      toast.success(isEdit ? "Ticket actualizado" : "Ticket creado");
      onOpenChange(false);
      onSaved();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "No se pudo guardar el ticket.",
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="bg-popover border-border text-popover-foreground sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="text-popover-foreground">
            {isEdit ? "Editar ticket" : "Nuevo ticket"}
          </DialogTitle>
          <DialogDescription className="text-muted-foreground">
            {isEdit
              ? "Actualice los datos del ticket."
              : "Registre una solicitud para darle seguimiento en la mesa de ayuda."}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="ticket-subject" className="text-muted-foreground">
              Asunto <span className="text-destructive">*</span>
            </Label>
            <Input
              id="ticket-subject"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder="No puedo entrar a mi cuenta"
              maxLength={200}
              className="bg-muted border-border text-foreground placeholder:text-muted-foreground"
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="ticket-contact" className="text-muted-foreground">
              Contacto
            </Label>
            <select
              id="ticket-contact"
              value={contactId}
              onChange={(e) => handleContactChange(e.target.value)}
              className={selectClass}
            >
              <option value="">Sin contacto (solicitante manual)</option>
              {contacts.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name || c.phone || c.email || c.id.slice(0, 8)}
                </option>
              ))}
            </select>
            {contacts.length === 0 && (
              <p className="text-xs text-muted-foreground">
                No hay contactos cargados. Puede escribir los datos del
                solicitante.
              </p>
            )}
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="ticket-name" className="text-muted-foreground">
                Solicitante
              </Label>
              <Input
                id="ticket-name"
                value={requesterName}
                onChange={(e) => setRequesterName(e.target.value)}
                placeholder="Nombre y apellido"
                maxLength={160}
                className="bg-muted border-border text-foreground placeholder:text-muted-foreground"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="ticket-email" className="text-muted-foreground">
                Correo
              </Label>
              <Input
                id="ticket-email"
                type="email"
                value={requesterEmail}
                onChange={(e) => setRequesterEmail(e.target.value)}
                placeholder="cliente@ejemplo.com"
                maxLength={200}
                className="bg-muted border-border text-foreground placeholder:text-muted-foreground"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="ticket-phone" className="text-muted-foreground">
                Teléfono
              </Label>
              <Input
                id="ticket-phone"
                value={requesterPhone}
                onChange={(e) => setRequesterPhone(e.target.value)}
                placeholder="+58 412 1234567"
                maxLength={40}
                className="bg-muted border-border text-foreground placeholder:text-muted-foreground"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="ticket-document" className="text-muted-foreground">
                Cédula / Documento
              </Label>
              <Input
                id="ticket-document"
                value={requesterDocument}
                onChange={(e) => setRequesterDocument(e.target.value)}
                placeholder="V-12345678"
                maxLength={40}
                className="bg-muted border-border text-foreground placeholder:text-muted-foreground"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="space-y-2">
              <Label htmlFor="ticket-priority" className="text-muted-foreground">
                Prioridad
              </Label>
              <select
                id="ticket-priority"
                value={priority}
                onChange={(e) =>
                  setPriority(e.target.value as SupportTicketPriority)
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
              <Label htmlFor="ticket-category" className="text-muted-foreground">
                Categoría
              </Label>
              <Input
                id="ticket-category"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                placeholder="Acceso, facturación..."
                maxLength={80}
                className="bg-muted border-border text-foreground placeholder:text-muted-foreground"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="ticket-assignee" className="text-muted-foreground">
                Asignado a
              </Label>
              <select
                id="ticket-assignee"
                value={assigneeId}
                onChange={(e) => setAssigneeId(e.target.value)}
                className={selectClass}
              >
                <option value="">Sin asignar</option>
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.full_name || "Sin nombre"}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="space-y-2">
            <Label htmlFor="ticket-description" className="text-muted-foreground">
              Descripción
            </Label>
            <Textarea
              id="ticket-description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Detalle de la solicitud..."
              rows={4}
              maxLength={8000}
              className="bg-muted border-border text-foreground placeholder:text-muted-foreground"
            />
          </div>

          <DialogFooter className="bg-popover border-border">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              className="border-border text-muted-foreground hover:bg-muted"
            >
              Cancelar
            </Button>
            <Button
              type="submit"
              disabled={saving}
              className="bg-primary hover:bg-primary/90 text-primary-foreground"
            >
              {saving && <Loader2 className="size-4 animate-spin" />}
              {isEdit ? "Actualizar" : "Crear ticket"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
