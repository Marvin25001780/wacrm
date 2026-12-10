"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";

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
import { formatDate, formatUsd, todayIso } from "@/lib/collections/format";
import type { CollectionPromise } from "@/types/collections";
import { cn } from "@/lib/utils";

interface RenegotiateDialogProps {
  promise: CollectionPromise | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
  /** Clase extra para el panel; la consola la usa para heredar su tema. */
  contentClassName?: string;
}

/**
 * 148 — renegociar una PTP. Crea un acuerdo nuevo enlazado al anterior
 * y cierra el anterior; el historial y la firma previa no se tocan.
 */
export function RenegotiateDialog({
  promise,
  open,
  onOpenChange,
  onSaved,
  contentClassName,
}: RenegotiateDialogProps) {
  const [amount, setAmount] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!promise) return;
    // Reinicio intencional al abrir otro acuerdo.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setAmount(Number(promise.amount).toFixed(2));
    setDueDate(promise.due_date >= todayIso() ? promise.due_date : "");
    setNotes("");
  }, [promise]);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!promise) return;

    const value = Number(amount);
    if (!Number.isFinite(value) || value <= 0) {
      toast.error("El monto debe ser mayor que cero.");
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
      toast.error("Elige la nueva fecha de pago.");
      return;
    }

    setSaving(true);
    try {
      const response = await fetch(
        `/api/cobranza/promises/${promise.id}/renegotiate`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ amount: value, dueDate, notes }),
        },
      );
      const json = (await response.json().catch(() => ({}))) as {
        error?: string;
      };
      if (!response.ok) {
        throw new Error(json.error ?? "No se pudo renegociar el acuerdo.");
      }

      toast.success("Acuerdo renegociado");
      onOpenChange(false);
      onSaved();
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "No se pudo renegociar el acuerdo.",
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={cn(
          "border-border bg-popover text-popover-foreground sm:max-w-md",
          contentClassName,
        )}
      >
        <DialogHeader>
          <DialogTitle className="text-popover-foreground">
            Renegociar acuerdo
          </DialogTitle>
          <DialogDescription className="text-muted-foreground">
            {promise
              ? `Reemplaza el acuerdo de ${formatUsd(promise.amount)} con vencimiento ${formatDate(promise.due_date)}. El anterior se cierra y queda en el historial.`
              : "Selecciona un acuerdo."}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label htmlFor="ren-amount" className="text-muted-foreground">
                Nuevo monto (USD)
              </Label>
              <Input
                id="ren-amount"
                type="number"
                min="0.01"
                step="0.01"
                value={amount}
                onChange={(event) => setAmount(event.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="ren-date" className="text-muted-foreground">
                Nueva fecha
              </Label>
              <Input
                id="ren-date"
                type="date"
                value={dueDate}
                onChange={(event) => setDueDate(event.target.value)}
              />
            </div>
          </div>

          <div className="space-y-2">
            <Label htmlFor="ren-notes" className="text-muted-foreground">
              Motivo
            </Label>
            <Textarea
              id="ren-notes"
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
              rows={2}
              placeholder="Qué cambió y por qué se acordó de nuevo"
            />
          </div>

          <DialogFooter className="border-border bg-popover">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              className="border-border text-muted-foreground hover:bg-muted"
            >
              Cancelar
            </Button>
            <Button type="submit" disabled={saving || !promise}>
              {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
              Renegociar
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
