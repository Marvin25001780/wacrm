'use client';

// ============================================================
// Preguntas sin respuesta (migración 156).
//
// Lista los mensajes de clientes donde la IA prefirió derivar a un
// asesor en vez de contestar. El equipo los revisa aquí y los marca
// como respondidos o ignorados; sirven para detectar huecos de
// conocimiento y convertirlos en Q&A o artículos.
// ============================================================

import { useCallback, useEffect, useState } from 'react';
import { Check, Inbox, Loader2, RefreshCw, X } from 'lucide-react';
import { toast } from 'sonner';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { cn } from '@/lib/utils';
import { useAuth } from '@/hooks/use-auth';

type UnansweredStatus = 'pending' | 'resolved' | 'ignored';

interface UnansweredItem {
  id: string;
  conversation_id: string | null;
  contact_id: string | null;
  channel: string | null;
  question: string;
  reason: string;
  agent_name: string | null;
  status: UnansweredStatus;
  created_at: string;
  resolved_at: string | null;
}

const FILTERS: Array<{ value: UnansweredStatus; label: string }> = [
  { value: 'pending', label: 'Pendientes' },
  { value: 'resolved', label: 'Respondidas' },
  { value: 'ignored', label: 'Ignoradas' },
];

const CHANNEL_LABEL: Record<string, string> = {
  whatsapp: 'WhatsApp',
  sms: 'SMS',
  webchat: 'Webchat',
  instagram: 'Instagram',
  facebook: 'Facebook',
};

function formatDate(value: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('es-VE', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function AiUnansweredQuestions() {
  const { accountId } = useAuth();
  const [filter, setFilter] = useState<UnansweredStatus>('pending');
  const [items, setItems] = useState<UnansweredItem[]>([]);
  const [pendingCount, setPendingCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [migrationMissing, setMigrationMissing] = useState(false);

  const load = useCallback(async () => {
    if (!accountId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/ai/unanswered?status=${encodeURIComponent(filter)}`,
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? 'No se pudieron cargar las preguntas.');
        return;
      }
      setItems(Array.isArray(data.items) ? data.items : []);
      setPendingCount(Number(data.pendingCount) || 0);
      setMigrationMissing(Boolean(data.migrationMissing));
    } catch {
      setError('No se pudieron cargar las preguntas.');
    } finally {
      setLoading(false);
    }
  }, [accountId, filter]);

  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    void load();
  }, [load]);
  /* eslint-enable react-hooks/set-state-in-effect */

  async function updateStatus(id: string, status: UnansweredStatus) {
    setBusyId(id);
    try {
      const res = await fetch('/api/ai/unanswered', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, status }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error ?? 'No se pudo actualizar la pregunta.');
        return;
      }
      toast.success(
        status === 'resolved'
          ? 'Marcada como respondida.'
          : 'Pregunta ignorada.',
      );
      await load();
    } catch {
      toast.error('No se pudo actualizar la pregunta.');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <Card>
      <CardHeader className="flex-row items-start justify-between gap-4 space-y-0">
        <div className="min-w-0">
          <CardTitle className="flex flex-wrap items-center gap-2 text-base">
            Preguntas sin respuesta
            {pendingCount > 0 && (
              <Badge variant="outline" className="text-[10px]">
                {pendingCount} pendiente{pendingCount === 1 ? '' : 's'}
              </Badge>
            )}
          </CardTitle>
          <p className="mt-1 text-sm text-muted-foreground">
            Mensajes de clientes en los que la IA decidió derivar a un asesor.
            Revísalos para convertirlos en conocimiento o responderlos.
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-1">
            {FILTERS.map((option) => (
              <button
                key={option.value}
                type="button"
                onClick={() => setFilter(option.value)}
                className={cn(
                  'rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors',
                  filter === option.value
                    ? 'bg-primary text-primary-foreground'
                    : 'bg-muted text-muted-foreground hover:text-foreground',
                )}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => void load()}
          disabled={loading}
          className="shrink-0"
        >
          {loading ? (
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          ) : (
            <RefreshCw className="mr-2 h-4 w-4" />
          )}
          Revisar
        </Button>
      </CardHeader>

      <CardContent className="space-y-3">
        {migrationMissing && (
          <p className="rounded-md border border-amber-600/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-700 dark:text-warning">
            Falta aplicar la migración 156 (tabla
            <code className="mx-1">ai_unanswered_questions</code>). Las
            preguntas se empezarán a registrar cuando esté creada.
          </p>
        )}

        {error && (
          <p className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {error}
          </p>
        )}

        {loading && items.length === 0 && !error && (
          <div className="flex items-center gap-2 py-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Cargando…
          </div>
        )}

        {!loading && !error && items.length === 0 && !migrationMissing && (
          <div className="flex items-center gap-2 rounded-md border border-dashed border-border px-3 py-4 text-sm text-muted-foreground">
            <Inbox className="h-4 w-4 shrink-0" />
            {filter === 'pending'
              ? 'No hay preguntas pendientes. Cuando la IA derive un hilo, aquí quedará el mensaje del cliente.'
              : 'No hay preguntas en este estado.'}
          </div>
        )}

        {items.length > 0 && (
          <ul className="space-y-2">
            {items.map((item) => {
              const busy = busyId === item.id;
              return (
                <li
                  key={item.id}
                  className="flex flex-col gap-2 rounded-md border border-border px-3 py-2 sm:flex-row sm:items-start sm:justify-between"
                >
                  <div className="min-w-0 space-y-1">
                    <p className="whitespace-pre-wrap break-words text-sm text-foreground">
                      {item.question}
                    </p>
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                      <Badge variant="outline" className="text-[10px]">
                        {CHANNEL_LABEL[item.channel ?? ''] ??
                          item.channel ??
                          'Canal'}
                      </Badge>
                      {item.agent_name && <span>{item.agent_name}</span>}
                      <span>{formatDate(item.created_at)}</span>
                      {item.conversation_id && (
                        <a
                          href={`/inbox?c=${item.conversation_id}`}
                          className="text-primary hover:underline"
                        >
                          Abrir conversación
                        </a>
                      )}
                    </div>
                  </div>

                  {item.status === 'pending' && (
                    <div className="flex shrink-0 gap-1">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => void updateStatus(item.id, 'resolved')}
                        disabled={busy}
                      >
                        {busy ? (
                          <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Check className="mr-1 h-3.5 w-3.5" />
                        )}
                        Respondida
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void updateStatus(item.id, 'ignored')}
                        disabled={busy}
                      >
                        <X className="mr-1 h-3.5 w-3.5" />
                        Ignorar
                      </Button>
                    </div>
                  )}

                  {item.status !== 'pending' && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => void updateStatus(item.id, 'pending')}
                      disabled={busy}
                      className="shrink-0"
                    >
                      Reabrir
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
