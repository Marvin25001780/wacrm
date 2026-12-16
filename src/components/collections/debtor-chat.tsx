"use client";

// ============================================================
// Conversación de WhatsApp del deudor dentro de la consola.
//
// Reutiliza el MISMO `MessageThread` de la bandeja de entrada, no una
// copia: historial, respuestas, reacciones, plantillas, adjuntos,
// audios, copiloto, etiquetas, estado y asignación funcionan igual que
// en /inbox. La única pieza nueva es resolver (o crear) el hilo del
// deudor por su teléfono y mantenerlo sincronizado por realtime.
// ============================================================

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Loader2,
  MessageCircle,
  RefreshCw,
} from "lucide-react";

import { MessageThread } from "@/components/inbox/message-thread";
import { Button } from "@/components/ui/button";
import { useRealtime } from "@/hooks/use-realtime";
import { isValidSmsPhone, normalizeSmsPhone } from "@/lib/sms/phone";
import type { CollectionWhatsappTarget } from "@/lib/collections/whatsapp";
import { cn } from "@/lib/utils";
import type {
  Contact,
  Conversation,
  ConversationStatus,
  Message,
} from "@/types";

interface DebtorChatProps {
  debtorId: string;
  debtorName: string;
  /** Canal del hilo que muestra la consola (WhatsApp o SMS). */
  channel?: "whatsapp" | "sms";
  /**
   * Se incrementa cuando el agente pulsa el botón WhatsApp de la
   * ficha. Si el hilo todavía no existe, se crea en ese momento; no
   * se crean conversaciones vacías por el simple hecho de abrir la
   * ficha de un deudor.
   */
  openSignal?: number;
  /** Se llama cuando sale un mensaje del agente (para tipificar por WhatsApp). */
  onSent?: () => void;
  className?: string;
}

interface Payload {
  target: CollectionWhatsappTarget;
  conversation: Conversation | null;
}

export function DebtorChat({
  debtorId,
  debtorName,
  channel = "whatsapp",
  openSignal = 0,
  onSent,
  className,
}: DebtorChatProps) {
  const [payload, setPayload] = useState<Payload | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resyncToken, setResyncToken] = useState(0);

  const lastSignalRef = useRef(openSignal);
  const lastScopeRef = useRef<string | null>(null);

  const load = useCallback(
    async (create: boolean) => {
      if (create) setCreating(true);
      else setLoading(true);
      setError(null);

      try {
        const params = new URLSearchParams({ debtor_id: debtorId, channel });
        if (create) params.set("create", "1");

        const response = await fetch(
          `/api/cobranza/whatsapp/chat?${params.toString()}`
        );
        const json = (await response.json().catch(() => ({}))) as {
          target?: CollectionWhatsappTarget;
          conversation?: Conversation | null;
          error?: string;
        };

        if (!response.ok || !json.target) {
          setError(json.error ?? "No se pudo abrir la conversación.");
          setPayload((current) => (current?.conversation ? current : null));
          return;
        }

        setPayload({
          target: json.target,
          conversation: json.conversation ?? null,
        });
        setMessages([]);
        setResyncToken((token) => token + 1);
      } catch {
        setError("Sin conexión con el servidor.");
        setPayload((current) => (current?.conversation ? current : null));
      } finally {
        setLoading(false);
        setCreating(false);
      }
    },
    [debtorId, channel]
  );

  /**
   * Cambio de canal del mismo contacto (WhatsApp, SMS, correo, etc.).
   * Solo se ofrece cuando ese canal ya tiene un hilo; si no, el
   * selector lo muestra deshabilitado como "Sin comunicación".
   */
  const openChannel = useCallback(
    async (nextConversationId: string) => {
      if (!nextConversationId) return;
      if (nextConversationId === payload?.conversation?.id) return;

      setSwitching(true);
      setError(null);

      try {
        const params = new URLSearchParams({
          debtor_id: debtorId,
          conversation_id: nextConversationId,
        });
        const response = await fetch(
          `/api/cobranza/whatsapp/chat?${params.toString()}`
        );
        const json = (await response.json().catch(() => ({}))) as {
          conversation?: Conversation | null;
          error?: string;
        };

        if (!response.ok || !json.conversation) {
          setError(json.error ?? "No se pudo abrir ese canal.");
          return;
        }

        setPayload((current) =>
          current
            ? { target: current.target, conversation: json.conversation ?? null }
            : current
        );
        setMessages([]);
        setResyncToken((token) => token + 1);
      } catch {
        setError("Sin conexión con el servidor.");
      } finally {
        setSwitching(false);
      }
    },
    [debtorId, payload?.conversation?.id]
  );

  // Carga inicial / cambio de deudor o de canal. Si el botón del canal
  // ya pidió abrir el hilo, se crea; si no, solo se busca el existente.
  useEffect(() => {
    const scope = `${debtorId}:${channel}`;
    if (lastScopeRef.current === scope) return;
    lastScopeRef.current = scope;
    lastSignalRef.current = openSignal;
    void load(openSignal > 0);
  }, [debtorId, channel, load, openSignal]);

  // Pulsar WhatsApp con la pestaña ya abierta vuelve a pedir el hilo
  // (y lo crea si hace falta).
  useEffect(() => {
    if (openSignal === lastSignalRef.current) return;
    lastSignalRef.current = openSignal;
    void load(true);
  }, [load, openSignal]);

  const conversationId = payload?.conversation?.id ?? null;

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setMessages([]);
  }, [conversationId]);

  useRealtime({
    channelName: conversationId
      ? `cobranza-chat-${conversationId}`
      : "cobranza-chat-idle",
    enabled: Boolean(conversationId),
    onMessageEvent: (event) => {
      if (!conversationId) return;
      const message = event.new;
      if (message.conversation_id !== conversationId) return;

      if (event.eventType === "INSERT") {
        setMessages((prev) =>
          prev.some((row) => row.id === message.id)
            ? prev
            : [...prev.filter((row) => !row.id.startsWith("temp-")), message]
        );
        if (message.sender_type === "agent") onSent?.();
      } else if (event.eventType === "UPDATE") {
        setMessages((prev) =>
          prev.map((row) =>
            row.id === message.id ? { ...row, ...message } : row
          )
        );
      }
    },
    onConversationEvent: (event) => {
      if (!conversationId || event.new.id !== conversationId) return;
      setPayload((prev) =>
        prev?.conversation
          ? {
              ...prev,
              conversation: { ...prev.conversation, ...event.new },
            }
          : prev
      );
    },
  });

  const target = payload?.target ?? null;
  const conversation = payload?.conversation ?? null;

  if (loading && !target) {
    return (
      <div
        className={cn(
          "flex h-56 items-center justify-center rounded-xl border border-border bg-card text-sm text-muted-foreground",
          className
        )}
      >
        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
        Abriendo la conversación…
      </div>
    );
  }

  if (!target) {
    return (
      <div
        className={cn(
          "rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-200",
          className
        )}
      >
        <div className="flex items-start gap-2">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div className="space-y-2">
            <p>{error ?? "No se pudo abrir la conversación."}</p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void load(false)}
            >
              <RefreshCw className="mr-2 h-3.5 w-3.5" />
              Reintentar
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const smsPhone = normalizeSmsPhone(target.phone_e164 ?? target.phone);
  const smsPhoneValid = channel === "sms" && isValidSmsPhone(smsPhone);

  const contact: Contact = conversation?.contact ?? {
    id: target.contact_id ?? "",
    user_id: "",
    account_id: target.account_id,
    phone:
      channel === "sms"
        ? smsPhone || target.phone || ""
        : target.phone_e164 ?? target.phone ?? "",
    name: target.display_name || debtorName,
    created_at: "",
    updated_at: "",
  };

  return (
    <div className={cn("space-y-2", className)}>
      {channel === "whatsapp" && !target.whatsapp_configured ? (
        <Banner>
          La cuenta no tiene línea de WhatsApp configurada. Ve a{" "}
          <span className="font-medium">Ajustes → WhatsApp</span> antes de
          enviar.
        </Banner>
      ) : channel === "whatsapp" && !target.whatsapp_connected ? (
        <Banner>
          La línea figura desconectada en Ajustes → WhatsApp. El envío puede
          fallar hasta reconectarla.
        </Banner>
      ) : channel === "sms" && !smsPhoneValid ? (
        <Banner>
          El deudor no tiene un teléfono válido para SMS. Corrígelo en la ficha.
        </Banner>
      ) : null}

      {error ? <Banner tone="red">{error}</Banner> : null}

      {switching ? (
        <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/30 px-3 py-1.5 text-xs text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          Cambiando de canal…
        </div>
      ) : null}

      {conversation ? (
        <div className="flex h-[560px] min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-card">
          <MessageThread
            conversation={conversation}
            contact={contact}
            messages={messages}
            onMessagesLoaded={setMessages}
            onNewMessage={(message) => {
              setMessages((prev) =>
                prev.some((row) => row.id === message.id)
                  ? prev
                  : [...prev, message]
              );
              if (message.sender_type === "agent") onSent?.();
            }}
            onUpdateMessage={(id, updates) =>
              setMessages((prev) =>
                prev.map((row) =>
                  row.id === id ? { ...row, ...updates } : row
                )
              )
            }
            onStatusChange={(id, status: ConversationStatus) =>
              setPayload((prev) =>
                prev?.conversation && prev.conversation.id === id
                  ? {
                      ...prev,
                      conversation: { ...prev.conversation, status },
                    }
                  : prev
              )
            }
            onAssignChange={(id, assignedAgentId) =>
              setPayload((prev) =>
                prev?.conversation && prev.conversation.id === id
                  ? {
                      ...prev,
                      conversation: {
                        ...prev.conversation,
                        assigned_agent_id: assignedAgentId ?? undefined,
                      },
                    }
                  : prev
              )
            }
            resyncToken={resyncToken}
            onRefresh={() => setResyncToken((token) => token + 1)}
            onOpenChannel={(_channel, nextConversationId) => {
              if (nextConversationId) void openChannel(nextConversationId);
            }}
          />
        </div>
      ) : (
        <div className="rounded-xl border border-dashed border-border bg-card px-4 py-8 text-center">
          <MessageCircle className="mx-auto h-8 w-8 text-muted-foreground" />
          <p className="mt-3 text-sm font-medium text-foreground">
            {debtorName} todavía no tiene conversación de{" "}
            {channel === "sms" ? "SMS" : "WhatsApp"}.
          </p>
          <p className="mx-auto mt-1 max-w-md text-xs text-muted-foreground">
            {channel === "sms"
              ? "Al abrirla se crea el hilo SMS en la bandeja de entrada. Desde ahí puedes escribirle y ver sus respuestas."
              : "Al abrirla se crea el hilo en la bandeja de entrada. El primer mensaje debe salir como plantilla aprobada; después podrás responder con texto libre dentro de la ventana de 24 h."}
          </p>
          <Button
            type="button"
            className="mt-4"
            onClick={() => void load(true)}
            disabled={creating || (channel === "sms" ? !smsPhoneValid : !target.phone_e164)}
          >
            {creating ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : (
              <MessageCircle className="mr-2 h-4 w-4" />
            )}
            Abrir conversación
          </Button>
          {channel === "whatsapp" && !target.phone_e164 ? (
            <p className="mt-2 text-xs text-amber-300">
              El deudor no tiene un teléfono válido para WhatsApp.
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}

function Banner({
  tone = "amber",
  children,
}: {
  tone?: "amber" | "red";
  children: React.ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex items-start gap-2 rounded-lg border px-3 py-2 text-xs",
        tone === "amber"
          ? "border-amber-500/30 bg-amber-500/10 text-amber-200"
          : "border-red-500/30 bg-red-500/10 text-red-300"
      )}
    >
      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <span>{children}</span>
    </div>
  );
}
