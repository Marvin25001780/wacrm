"use client";

// ============================================================
// Envío rápido de SMS / correo desde la ficha del deudor.
//
// Son canales reales del negocio, no atajos simulados:
//   - SMS sale por la línea de textbee configurada (`/api/sms/send`).
//   - Correo sale por el buzón Mailflare conectado (`/api/email/send`).
// Si el negocio no los tiene configurados, el servidor devuelve el
// motivo y se muestra tal cual; no se finge un envío correcto.
// ============================================================

import { useState } from "react";
import { Loader2, Mail, MessageSquare, Send } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

export type OutboundChannel = "sms" | "email";

interface OutboundMessageDialogProps {
  open: boolean;
  channel: OutboundChannel | null;
  onOpenChange: (open: boolean) => void;
  debtorName: string;
  phone: string | null;
  email: string | null;
  onSent?: (channel: OutboundChannel) => void;
}

export function OutboundMessageDialog({
  open,
  channel,
  onOpenChange,
  debtorName,
  phone,
  email,
  onSent,
}: OutboundMessageDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="cobranza-cockpit sm:max-w-lg">
        {channel ? (
          <OutboundForm
            key={channel}
            channel={channel}
            debtorName={debtorName}
            phone={phone}
            email={email}
            onClose={() => onOpenChange(false)}
            onSent={onSent}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function OutboundForm({
  channel,
  debtorName,
  phone,
  email,
  onClose,
  onSent,
}: {
  channel: OutboundChannel;
  debtorName: string;
  phone: string | null;
  email: string | null;
  onClose: () => void;
  onSent?: (channel: OutboundChannel) => void;
}) {
  const isEmail = channel === "email";
  const recipient = isEmail ? email : phone;

  const [subject, setSubject] = useState("");
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canSend =
    Boolean(recipient) &&
    text.trim().length > 0 &&
    (!isEmail || subject.trim().length > 0);

  async function send() {
    if (sending || !recipient || !canSend) return;
    setSending(true);
    setError(null);

    try {
      const response = await fetch(
        isEmail ? "/api/email/send" : "/api/sms/send",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(
            isEmail
              ? { to: recipient, subject: subject.trim(), text: text.trim() }
              : { to: recipient, message: text.trim() }
          ),
        }
      );
      const json = (await response.json().catch(() => ({}))) as {
        error?: string;
      };

      if (!response.ok) {
        setError(json.error ?? "No se pudo enviar el mensaje.");
        return;
      }

      toast.success(
        isEmail
          ? `Correo enviado a ${recipient}`
          : `SMS enviado a ${recipient}`
      );
      onSent?.(channel);
      onClose();
    } catch {
      setError("Sin conexión con el servidor. El mensaje no se envió.");
    } finally {
      setSending(false);
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2">
          {isEmail ? (
            <Mail className="h-4 w-4" />
          ) : (
            <MessageSquare className="h-4 w-4" />
          )}
          {isEmail ? "Enviar correo" : "Enviar SMS"}
        </DialogTitle>
        <DialogDescription>
          {debtorName} ·{" "}
          {recipient ?? (isEmail ? "sin correo registrado" : "sin teléfono")}
        </DialogDescription>
      </DialogHeader>

      <div className="space-y-3">
        {!recipient ? (
          <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-warning">
            {isEmail
              ? "El deudor no tiene correo registrado. Agrégalo en la ficha antes de enviar."
              : "El deudor no tiene teléfono registrado."}
          </p>
        ) : null}

        {isEmail ? (
          <div className="space-y-1.5">
            <Label htmlFor="outbound-subject">Asunto</Label>
            <Input
              id="outbound-subject"
              value={subject}
              onChange={(event) => setSubject(event.target.value)}
              placeholder="Seguimiento de tu crédito"
              disabled={sending}
              maxLength={200}
            />
          </div>
        ) : null}

        <div className="space-y-1.5">
          <Label htmlFor="outbound-text">
            {isEmail ? "Mensaje" : "Texto del SMS"}
          </Label>
          <Textarea
            id="outbound-text"
            rows={isEmail ? 6 : 4}
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder={
              isEmail
                ? "Escribe el correo para el deudor…"
                : "Escribe el SMS para el deudor…"
            }
            disabled={sending}
            maxLength={isEmail ? 8000 : 480}
          />
          <p className="text-[11px] text-muted-foreground">
            {isEmail
              ? "Sale desde el buzón conectado; la firma configurada se agrega automáticamente."
              : `${text.length}/480 caracteres. Sale desde la línea SMS del negocio.`}
          </p>
        </div>

        {error ? (
          <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-destructive">
            {error}
          </p>
        ) : null}
      </div>

      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          onClick={onClose}
          disabled={sending}
        >
          Cancelar
        </Button>
        <Button type="button" onClick={() => void send()} disabled={!canSend || sending}>
          {sending ? (
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          ) : (
            <Send className="mr-2 h-4 w-4" />
          )}
          {isEmail ? "Enviar correo" : "Enviar SMS"}
        </Button>
      </DialogFooter>
    </>
  );
}
