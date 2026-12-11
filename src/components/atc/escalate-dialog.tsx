'use client';

// ============================================================
// EscalateDialog — traspaso de una conversación a otra cola.
//
// El formulario lo define cada cola (`atc_escalation_forms`). Aquí
// solo se pinta y se valida lo evidente; la RPC
// `atc_escalate_conversation` vuelve a validar en la base y rechaza
// el traspaso si falta un campo obligatorio o si ya hay uno
// pendiente. Así la regla no depende de la pantalla.
// ============================================================

import { useEffect, useMemo, useState } from 'react';
import { AlertCircle, Loader2, Send } from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useAuth } from '@/hooks/use-auth';
import { createClient } from '@/lib/supabase/client';
import {
  atcQueueKindLabel,
  parseAtcFormFields,
  type AtcQueue,
} from '@/lib/atc/queues';

interface EscalateDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  conversationId: string | null;
  /** Se dispara al crear el escalamiento, para refrescar la bandeja. */
  onEscalated?: (conversationId: string) => void;
}

export function EscalateDialog({
  open,
  onOpenChange,
  conversationId,
  onEscalated,
}: EscalateDialogProps) {
  const supabase = createClient();
  const { accountId } = useAuth();

  const [queues, setQueues] = useState<AtcQueue[]>([]);
  const [queueId, setQueueId] = useState('');
  const [fields, setFields] = useState<ReturnType<typeof parseAtcFormFields>>(
    []
  );
  const [instructions, setInstructions] = useState<string | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [note, setNote] = useState('');
  const [loadingQueues, setLoadingQueues] = useState(false);
  const [loadingForm, setLoadingForm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Reinicia el formulario al abrir. Se hace en render (no en un
  // efecto) para no encadenar renders: patrón recomendado por React
  // para estado que depende de un cambio de prop.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setQueueId('');
      setFields([]);
      setInstructions(null);
      setValues({});
      setNote('');
      setError(null);
      setSaving(false);
      setLoadingQueues(true);
    }
  }

  // Al cambiar de cola se limpia el formulario anterior.
  const [prevQueueId, setPrevQueueId] = useState(queueId);
  if (queueId !== prevQueueId) {
    setPrevQueueId(queueId);
    setFields([]);
    setInstructions(null);
    setValues({});
    setLoadingForm(Boolean(queueId));
  }

  // Colas activas del negocio.
  useEffect(() => {
    if (!open || !accountId) return;
    let cancelled = false;

    supabase
      .from('atc_queues')
      .select('*')
      .eq('account_id', accountId)
      .eq('active', true)
      .order('sort_order', { ascending: true })
      .then(({ data, error: fetchError }) => {
        if (cancelled) return;
        setLoadingQueues(false);
        if (fetchError) {
          console.error('Failed to load ATC queues:', fetchError);
          setError(
            fetchError.code === '42P01'
              ? 'Falta aplicar la migración 151 (colas ATC).'
              : 'No se pudieron cargar las colas.'
          );
          return;
        }
        setQueues((data ?? []) as AtcQueue[]);
      });

    return () => {
      cancelled = true;
    };
  }, [open, accountId, supabase]);

  // Formulario de la cola elegida.
  useEffect(() => {
    if (!open || !queueId) return;
    let cancelled = false;

    supabase
      .from('atc_escalation_forms')
      .select('fields, instructions')
      .eq('queue_id', queueId)
      .eq('active', true)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
      .then(({ data, error: fetchError }) => {
        if (cancelled) return;
        setLoadingForm(false);
        if (fetchError) {
          console.error('Failed to load escalation form:', fetchError);
          setFields([]);
          setInstructions(null);
          return;
        }
        const row = data as {
          fields?: unknown;
          instructions?: string | null;
        } | null;
        setFields(parseAtcFormFields(row?.fields));
        setInstructions(row?.instructions ?? null);
      });

    return () => {
      cancelled = true;
    };
  }, [open, queueId, supabase]);

  const selectedQueue = useMemo(
    () => queues.find((queue) => queue.id === queueId) ?? null,
    [queues, queueId]
  );

  const missing = useMemo(
    () =>
      fields.filter(
        (field) => field.required && !String(values[field.key] ?? '').trim()
      ),
    [fields, values]
  );

  async function handleSubmit() {
    if (!conversationId || !queueId) {
      setError('Elija la cola destino.');
      return;
    }
    if (missing.length > 0) {
      setError(`Complete: ${missing.map((field) => field.label).join(', ')}`);
      return;
    }

    setSaving(true);
    setError(null);

    const { error: rpcError } = await supabase.rpc(
      'atc_escalate_conversation',
      {
        p_conversation_id: conversationId,
        p_to_queue_id: queueId,
        p_form_data: values,
        p_note: note.trim() || null,
      }
    );

    setSaving(false);

    if (rpcError) {
      console.error('Failed to escalate conversation:', rpcError);
      setError(rpcError.message || 'No se pudo escalar la conversación.');
      return;
    }

    toast.success(
      selectedQueue
        ? `Caso escalado a ${selectedQueue.name}.`
        : 'Caso escalado.'
    );
    onEscalated?.(conversationId);
    onOpenChange(false);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="border-border bg-card max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Escalar el caso</DialogTitle>
          <DialogDescription>
            El hilo pasa a la cola elegida. Complete lo que pide el formulario:
            el siguiente nivel debe poder retomar el caso sin volver a
            preguntarle al cliente.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-1">
          <div className="space-y-2">
            <Label htmlFor="atc-queue">Cola destino</Label>
            <Select
              value={queueId}
              onValueChange={(value) => setQueueId(value ?? '')}
            >
              <SelectTrigger id="atc-queue" className="bg-background">
                <SelectValue
                  placeholder={
                    loadingQueues ? 'Cargando colas…' : 'Elija una cola'
                  }
                />
              </SelectTrigger>
              <SelectContent>
                {queues.map((queue) => (
                  <SelectItem key={queue.id} value={queue.id}>
                    {queue.name}
                    <span className="text-muted-foreground ml-2 text-xs">
                      {atcQueueKindLabel(queue.kind)}
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {!loadingQueues && queues.length === 0 && !error && (
              <p className="text-muted-foreground text-xs">
                No hay colas activas. Créelas o actívelas en ATC → Colas.
              </p>
            )}
            {selectedQueue?.description && (
              <p className="text-muted-foreground text-xs">
                {selectedQueue.description}
              </p>
            )}
          </div>

          {instructions && (
            <div className="border-border bg-muted/40 text-muted-foreground rounded-md border px-3 py-2 text-xs">
              {instructions}
            </div>
          )}

          {loadingForm ? (
            <div className="text-muted-foreground flex items-center gap-2 text-sm">
              <Loader2 className="h-4 w-4 animate-spin" />
              Cargando formulario…
            </div>
          ) : (
            fields.map((field) => {
              const id = `atc-field-${field.key}`;
              const value = values[field.key] ?? '';
              const setValue = (next: string) =>
                setValues((prev) => ({ ...prev, [field.key]: next }));

              return (
                <div key={field.key} className="space-y-2">
                  <Label htmlFor={id}>
                    {field.label}
                    {field.required && (
                      <span className="text-destructive ml-1">*</span>
                    )}
                  </Label>

                  {field.type === 'textarea' ? (
                    <Textarea
                      id={id}
                      value={value}
                      onChange={(event) => setValue(event.target.value)}
                      rows={3}
                      className="bg-background"
                    />
                  ) : field.type === 'select' ? (
                    <Select
                      value={value}
                      onValueChange={(next) => setValue(next ?? '')}
                    >
                      <SelectTrigger id={id} className="bg-background">
                        <SelectValue placeholder="Seleccione" />
                      </SelectTrigger>
                      <SelectContent>
                        {(field.options ?? []).map((option) => (
                          <SelectItem key={option} value={option}>
                            {option}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : (
                    <Input
                      id={id}
                      type={
                        field.type === 'number'
                          ? 'number'
                          : field.type === 'date'
                            ? 'date'
                            : 'text'
                      }
                      value={value}
                      onChange={(event) => setValue(event.target.value)}
                      className="bg-background"
                    />
                  )}
                </div>
              );
            })
          )}

          <div className="space-y-2">
            <Label htmlFor="atc-note">Nota para el siguiente nivel</Label>
            <Textarea
              id="atc-note"
              value={note}
              onChange={(event) => setNote(event.target.value)}
              rows={2}
              placeholder="Contexto breve: qué se intentó y qué falta."
              className="bg-background"
            />
          </div>

          {error && (
            <div className="border-destructive/40 bg-destructive/10 text-destructive flex items-start gap-2 rounded-md border px-3 py-2 text-sm">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={saving}
          >
            Cancelar
          </Button>
          <Button onClick={handleSubmit} disabled={saving || !queueId}>
            {saving ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : (
              <Send className="mr-2 h-4 w-4" />
            )}
            Escalar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
