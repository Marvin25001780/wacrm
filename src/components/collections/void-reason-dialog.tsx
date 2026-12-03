"use client";

// ============================================================
// Diálogo de anulación con motivo obligatorio (bloque 142).
//
// Lo usan la ficha del deudor (pago suelto) y la bandeja de
// comprobantes (comprobante aprobado). El servidor vuelve a exigir
// el motivo; aquí solo se muestra el error tal cual.
// ============================================================

import { useEffect, useState } from "react";
import { Loader2, Undo2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  normalizeVoidReason,
  VOID_REASON_MAX,
  VOID_REASON_MIN,
} from "@/lib/collections/corrections";

interface VoidReasonDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: React.ReactNode;
  confirmLabel?: string;
  onConfirm: (reason: string) => Promise<void>;
}

export function VoidReasonDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel = "Anular",
  onConfirm,
}: VoidReasonDialogProps) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    // Reinicio intencional al abrir un registro distinto.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setReason("");
    setError(null);
  }, [open]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const normalized = normalizeVoidReason(reason);
    if (!normalized) {
      setError(
        `Escribe el motivo (mínimo ${VOID_REASON_MIN} caracteres).`,
      );
      return;
    }

    setBusy(true);
    setError(null);
    try {
      await onConfirm(normalized);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "No se pudo anular el registro.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>

          <div className="mt-4 space-y-2">
            <Label htmlFor="void-reason">Motivo</Label>
            <Textarea
              id="void-reason"
              autoFocus
              rows={3}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="Ej. monto duplicado, tasa equivocada, cuota incorrecta…"
              maxLength={VOID_REASON_MAX}
              disabled={busy}
            />
            <p className="text-[11px] text-muted-foreground">
              Queda registrado en la bitácora con tu usuario. No se puede
              deshacer.
            </p>
            {error ? (
              <p className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                {error}
              </p>
            ) : null}
          </div>

          <DialogFooter className="mt-4">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={busy}
            >
              Cancelar
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <Undo2 className="mr-2 h-4 w-4" />
              )}
              {confirmLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
