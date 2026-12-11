"use client";

// ============================================================
// Ficha 360 de ATC — alertas de reapertura y reincidencia.
//
// No repite la cédula ni los datos del contacto: eso ya está arriba,
// en la ficha del contacto. Aquí solo aparecen las señales que
// cambian la forma de atender el caso.
// ============================================================

import { useEffect, useState } from "react";
import { History } from "lucide-react";

import { createClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";
import {
  atcAlerts,
  normalizeAtcContext,
  type AtcAlert,
  type AtcAlertTone,
  type AtcConversationContext,
} from "@/lib/atc/context";

const TONE_CLASSES: Record<AtcAlertTone, string> = {
  danger: "border-destructive/30 bg-destructive/10 text-destructive",
  warning: "border-amber-500/30 bg-amber-500/10 text-warning",
  info: "border-sky-500/30 bg-sky-500/10 text-info",
};

interface AtcContextCardProps {
  conversationId: string | null;
  /** Cambia cuando el hilo cambia de estado, para recargar el contexto. */
  status?: string | null;
}

export function AtcContextCard({
  conversationId,
  status,
}: AtcContextCardProps) {
  // Se guarda junto al id para no mostrar el contexto del hilo anterior
  // mientras llega la respuesta del hilo nuevo.
  const [loaded, setLoaded] = useState<{
    id: string;
    context: AtcConversationContext | null;
  } | null>(null);

  useEffect(() => {
    if (!conversationId) return;

    let cancelled = false;
    const supabase = createClient();

    void supabase
      .rpc("atc_conversation_context", { p_conversation_id: conversationId })
      .then(({ data, error }) => {
        if (cancelled) return;
        if (error) {
          // La ficha es un apoyo: si la RPC falla no se tumba la bandeja.
          console.error("No se pudo cargar el contexto ATC:", error);
        }
        setLoaded({
          id: conversationId,
          context: error ? null : normalizeAtcContext(data),
        });
      });

    return () => {
      cancelled = true;
    };
  }, [conversationId, status]);

  const context =
    conversationId && loaded?.id === conversationId ? loaded.context : null;
  const alerts: AtcAlert[] = atcAlerts(context);
  if (!conversationId || alerts.length === 0) return null;

  return (
    <div className="mt-3 rounded-lg border border-border bg-card/60 p-3">
      <div className="flex items-center gap-2 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
        <History className="h-3 w-3" />
        Contexto ATC
      </div>
      <div className="mt-2 space-y-1.5">
        {alerts.map((alert) => (
          <div
            key={alert.id}
            className={cn(
              "rounded-md border px-2 py-1.5",
              TONE_CLASSES[alert.tone],
            )}
          >
            <p className="text-[11px] font-medium">{alert.title}</p>
            <p className="mt-0.5 text-[10px] leading-snug opacity-80">
              {alert.detail}
            </p>
          </div>
        ))}
      </div>
    </div>
  );
}
