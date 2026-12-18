'use client';

// ============================================================
// /webchat/[token] — widget público de chat  ·  módulo 2.6
//
// Página sin sesión que se embebe (iframe) o se comparte como enlace
// directo. Crea una conversación real (contacto + hilo `webchat`) y
// muestra en vivo las respuestas de flujos, automatizaciones, IA o
// agentes consultando los mensajes de su propia sesión anónima.
// ============================================================

import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'next/navigation';
import { Loader2, MessageCircle, RotateCcw, Send } from 'lucide-react';
import type { WebchatPublicConfig } from '@/types';

type Status = 'loading' | 'notfound' | 'form' | 'chat';

interface WidgetOption {
  id: string;
  title: string;
  description?: string;
}

interface InteractivePayload {
  kind: 'buttons' | 'list';
  body?: string;
  header?: string;
  footer?: string;
  buttons?: WidgetOption[];
  button_label?: string;
  sections?: Array<{
    title?: string;
    rows: WidgetOption[];
  }>;
}

interface WidgetMessage {
  id: string;
  sender_type: 'customer' | 'agent' | 'bot';
  content_type: string;
  content_text: string | null;
  media_url: string | null;
  interactive_payload: InteractivePayload | null;
  created_at: string;
}

function sessionKey(token: string) {
  return `webchat_session:${token}`;
}

export default function WebchatWidgetPage() {
  const params = useParams<{ token: string }>();
  const token = params?.token ?? '';

  const [config, setConfig] = useState<WebchatPublicConfig | null>(null);
  const [status, setStatus] = useState<Status>(token ? 'loading' : 'notfound');

  // Formulario inicial
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [firstMessage, setFirstMessage] = useState('');
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Chat
  const [session, setSession] = useState<string | null>(null);
  const [messages, setMessages] = useState<WidgetMessage[]>([]);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [chatError, setChatError] = useState('');

  const endRef = useRef<HTMLDivElement>(null);

  const accent = config?.color || '#2563eb';

  const fetchMessages = useCallback(
    async (
      s: string,
    ): Promise<{ status: number; messages: WidgetMessage[] | null }> => {
      try {
        const res = await fetch(`/api/webchat/widget/${token}/messages`, {
          headers: { 'x-webchat-session': s },
          cache: 'no-store',
        });
        if (!res.ok) return { status: res.status, messages: null };
        const data = (await res.json()) as { messages?: WidgetMessage[] };
        return { status: res.status, messages: data.messages ?? [] };
      } catch {
        return { status: 0, messages: null };
      }
    },
    [token],
  );

  // Carga inicial: config + intento de reanudar sesión guardada.
  useEffect(() => {
    let active = true;
    if (!token) return;
    (async () => {
      try {
        const res = await fetch(`/api/webchat/widget/${token}`);
        if (!active) return;
        if (!res.ok) {
          setStatus('notfound');
          return;
        }
        const data = (await res.json()) as WebchatPublicConfig;
        setConfig(data);

        const saved = window.localStorage.getItem(sessionKey(token));
        if (saved) {
          const restored = await fetchMessages(saved);
          if (!active) return;
          if (restored.messages) {
            setSession(saved);
            setMessages(restored.messages);
            setStatus('chat');
            return;
          }
          if (restored.status === 404 || restored.status === 400) {
            window.localStorage.removeItem(sessionKey(token));
          }
        }
        if (active) setStatus('form');
      } catch {
        if (active) setStatus('notfound');
      }
    })();
    return () => {
      active = false;
    };
  }, [token, fetchMessages]);

  // Polling de mensajes mientras hay chat abierto.
  useEffect(() => {
    if (status !== 'chat' || !session) return;
    let active = true;
    const load = async () => {
      const { status: code, messages: rows } = await fetchMessages(session);
      if (!active) return;
      if (rows) {
        setMessages(rows);
        return;
      }
      if (code === 404 || code === 400) {
        window.localStorage.removeItem(sessionKey(token));
        setSession(null);
        setMessages([]);
        setStatus('form');
      }
    };
    const id = window.setInterval(load, 3000);
    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, [status, session, token, fetchMessages]);

  // Autoscroll al último mensaje.
  useEffect(() => {
    if (status === 'chat') {
      endRef.current?.scrollIntoView({ block: 'end' });
    }
  }, [messages.length, status]);

  const startNew = () => {
    window.localStorage.removeItem(sessionKey(token));
    setSession(null);
    setMessages([]);
    setText('');
    setChatError('');
    setFormError('');
    setFirstMessage('');
    setStatus('form');
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');
    if (!name.trim()) {
      setFormError('El nombre es obligatorio.');
      return;
    }
    if (!phone.trim() && !email.trim()) {
      setFormError('Deja un teléfono o un correo para contactarte.');
      return;
    }
    if (!firstMessage.trim()) {
      setFormError('Escribe tu mensaje para iniciar la conversación.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch(`/api/webchat/widget/${token}/submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name,
          phone,
          email,
          message: firstMessage,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFormError(data.error ?? 'No se pudo enviar. Intenta de nuevo.');
        return;
      }
      const newSession =
        typeof data.session === 'string' ? data.session : null;
      if (!newSession) {
        setFormError('No se pudo iniciar la conversación.');
        return;
      }
      window.localStorage.setItem(sessionKey(token), newSession);
      setSession(newSession);
      setMessages([]);
      setStatus('chat');
      const { messages: rows } = await fetchMessages(newSession);
      if (rows) setMessages(rows);
    } catch {
      setFormError('No se pudo enviar. Intenta de nuevo.');
    } finally {
      setSubmitting(false);
    }
  };

  const sendText = async () => {
    const body = text.trim();
    if (!session || !body || sending) return;
    setSending(true);
    setChatError('');
    try {
      const res = await fetch(`/api/webchat/widget/${token}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session, text: body }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setChatError(data.error ?? 'No se pudo enviar. Intenta de nuevo.');
        return;
      }
      setText('');
      const { messages: rows } = await fetchMessages(session);
      if (rows) setMessages(rows);
    } catch {
      setChatError('No se pudo enviar. Intenta de nuevo.');
    } finally {
      setSending(false);
    }
  };

  const sendInteractive = async (replyId: string, title: string) => {
    if (!session || sending) return;
    setSending(true);
    setChatError('');
    try {
      const res = await fetch(`/api/webchat/widget/${token}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          session,
          interactive_reply_id: replyId,
          interactive_reply_title: title,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setChatError(data.error ?? 'No se pudo enviar. Intenta de nuevo.');
        return;
      }
      const { messages: rows } = await fetchMessages(session);
      if (rows) setMessages(rows);
    } catch {
      setChatError('No se pudo enviar. Intenta de nuevo.');
    } finally {
      setSending(false);
    }
  };

  if (status === 'loading') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background">
        <Loader2 className="size-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (status === 'notfound' || !config) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-2 bg-background text-muted-foreground">
        <MessageCircle className="size-8" />
        <p className="text-sm">Este widget no está disponible.</p>
      </div>
    );
  }

  const lastMessage = messages.length > 0 ? messages[messages.length - 1] : null;

  return (
    <div className="flex min-h-screen items-center justify-center bg-muted/30 p-4">
      <div className="flex w-full max-w-sm flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-lg">
        <div className="px-5 py-4 text-white" style={{ backgroundColor: accent }}>
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <MessageCircle className="size-5 shrink-0" />
              <p className="truncate font-semibold">{config.title}</p>
            </div>
            {status === 'chat' && (
              <button
                type="button"
                onClick={startNew}
                title="Nueva conversación"
                aria-label="Nueva conversación"
                className="flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs text-white/85 transition-colors hover:bg-white/15 hover:text-white"
              >
                <RotateCcw className="size-3.5" />
                Nueva
              </button>
            )}
          </div>
          {config.welcome_message && (
            <p className="mt-1 text-sm text-white/85">{config.welcome_message}</p>
          )}
        </div>

        {status === 'form' ? (
          <form onSubmit={submit} className="space-y-3 p-5">
            <Field label="Nombre">
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Tu nombre"
                className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground outline-none focus:border-ring"
              />
            </Field>
            <Field label="Teléfono (WhatsApp)">
              <input
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+58 414 123 4567"
                className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground outline-none focus:border-ring"
              />
            </Field>
            <Field label="Correo">
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="tu@correo.com"
                className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground outline-none focus:border-ring"
              />
            </Field>
            <Field label="Mensaje">
              <textarea
                value={firstMessage}
                onChange={(e) => setFirstMessage(e.target.value)}
                rows={3}
                placeholder="¿En qué podemos ayudarte?"
                className="w-full resize-none rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground outline-none focus:border-ring"
              />
            </Field>

            {formError && <p className="text-xs text-destructive">{formError}</p>}

            <button
              type="submit"
              disabled={submitting}
              className="flex w-full items-center justify-center gap-2 rounded-md px-4 py-2.5 text-sm font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-60"
              style={{ backgroundColor: accent }}
            >
              {submitting && <Loader2 className="size-4 animate-spin" />}
              {config.button_text || 'Enviar'}
            </button>
            <p className="text-center text-[11px] text-muted-foreground">
              Con la tecnología de NEXUS CRM
            </p>
          </form>
        ) : (
          <div className="flex flex-col">
            <div className="flex max-h-[60vh] min-h-[240px] flex-col gap-2 overflow-y-auto p-4">
              {messages.length === 0 && (
                <p className="py-8 text-center text-sm text-muted-foreground">
                  Enviando tu mensaje…
                </p>
              )}
              {messages.map((m) => {
                const mine = m.sender_type === 'customer';
                const payload =
                  m.interactive_payload &&
                  typeof m.interactive_payload === 'object'
                    ? m.interactive_payload
                    : null;
                const showOptions =
                  !mine &&
                  m.content_type === 'interactive' &&
                  payload !== null &&
                  lastMessage?.id === m.id;
                return (
                  <div
                    key={m.id}
                    className={`flex flex-col ${mine ? 'items-end' : 'items-start'}`}
                  >
                    <div
                      className={`max-w-[85%] whitespace-pre-wrap break-words rounded-2xl px-3 py-2 text-sm ${
                        mine
                          ? 'rounded-br-md text-white'
                          : 'rounded-bl-md bg-muted text-foreground'
                      }`}
                      style={mine ? { backgroundColor: accent } : undefined}
                    >
                      {renderContent(m, payload)}
                    </div>
                    {showOptions && payload && (
                      <div className="mt-1 flex w-full max-w-[85%] flex-col gap-1.5">
                        {(payload.kind === 'buttons'
                          ? (payload.buttons ?? [])
                          : (payload.sections ?? []).flatMap((s) => s.rows ?? [])
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            disabled={sending}
                            onClick={() => sendInteractive(opt.id, opt.title)}
                            className="w-full rounded-lg border bg-background px-3 py-2 text-left text-sm text-foreground transition-colors hover:bg-muted disabled:opacity-60"
                            style={{ borderColor: accent }}
                          >
                            <span className="font-medium">{opt.title}</span>
                            {opt.description ? (
                              <span className="block text-xs text-muted-foreground">
                                {opt.description}
                              </span>
                            ) : null}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
              <div ref={endRef} />
            </div>

            {chatError && (
              <p className="px-4 pb-1 text-xs text-destructive">{chatError}</p>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void sendText();
              }}
              className="flex items-center gap-2 border-t border-border p-3"
            >
              <input
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="Escribe tu mensaje…"
                maxLength={2000}
                className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground outline-none focus:border-ring"
              />
              <button
                type="submit"
                disabled={sending || !text.trim()}
                aria-label="Enviar"
                className="flex size-9 shrink-0 items-center justify-center rounded-md text-white transition-opacity hover:opacity-90 disabled:opacity-50"
                style={{ backgroundColor: accent }}
              >
                {sending ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <Send className="size-4" />
                )}
              </button>
            </form>
            <p className="pb-2 text-center text-[11px] text-muted-foreground">
              Con la tecnología de NEXUS CRM
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

function renderContent(m: WidgetMessage, payload: InteractivePayload | null) {
  if (m.content_type === 'interactive' && payload?.body) {
    return (
      <>
        {payload.body}
        {payload.footer ? (
          <span className="mt-1 block text-xs opacity-70">{payload.footer}</span>
        ) : null}
      </>
    );
  }
  if (
    (m.content_type === 'image' ||
      m.content_type === 'audio' ||
      m.content_type === 'video') &&
    m.media_url
  ) {
    if (m.content_type === 'image') {
      return (
        <span>
          <img
            src={m.media_url}
            alt={m.content_text || 'Imagen'}
            className="max-w-full rounded-lg"
          />
          {m.content_text ? <span className="mt-1 block">{m.content_text}</span> : null}
        </span>
      );
    }
    return (
      <span>
        <a href={m.media_url} target="_blank" rel="noreferrer" className="underline">
          {m.content_text || 'Abrir archivo'}
        </a>
      </span>
    );
  }
  return <>{m.content_text || (m.content_type === 'interactive' ? '[Respuesta]' : '')}</>;
}

function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <label className="block space-y-1">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}
