'use client';

// ============================================================
// Colas y escalamientos (migración 151).
//
// Dos trabajos en una pantalla:
//   1. Operación: aceptar un caso escalado o devolverlo con motivo.
//   2. Configuración: activar/desactivar colas y asignarles un grupo.
//
// La aceptación y el rebote pasan por RPC, no por UPDATE directo,
// porque también mueven el estado del hilo y dejan bitácora.
// ============================================================

import { useCallback, useEffect, useMemo, useState } from 'react';
import { formatDistanceToNow } from 'date-fns';
import { es } from 'date-fns/locale';
import {
  AlertTriangle,
  Check,
  Loader2,
  RefreshCw,
  RotateCcw,
  Settings2,
  Users,
} from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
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
  ATC_RETURN_REASON_MIN,
  atcQueueKindLabel,
  type AtcEscalation,
  type AtcQueue,
} from '@/lib/atc/queues';

interface GroupRow {
  id: string;
  name: string;
}

type EscalationRow = AtcEscalation & {
  queue?: { name: string; color: string } | null;
  conversation?: {
    id: string;
    channel: string | null;
    contact?: { name: string | null; phone: string | null } | null;
  } | null;
};

const STATUS_LABEL: Record<AtcEscalation['status'], string> = {
  pending: 'Pendiente',
  accepted: 'Aceptado',
  returned: 'Devuelto',
  cancelled: 'Cancelado',
};

const STATUS_TONE: Record<AtcEscalation['status'], string> = {
  pending: 'border-violet-500/40 text-violet-600 dark:text-violet-400',
  accepted: 'border-emerald-500/40 text-emerald-600 dark:text-emerald-400',
  returned: 'border-amber-500/40 text-amber-600 dark:text-amber-400',
  cancelled: 'border-border text-muted-foreground',
};

export default function AtcQueuesPage() {
  const supabase = createClient();
  const { accountId, canEditSettings } = useAuth();

  const [queues, setQueues] = useState<AtcQueue[]>([]);
  const [groups, setGroups] = useState<GroupRow[]>([]);
  const [escalations, setEscalations] = useState<EscalationRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [missingMigration, setMissingMigration] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [detail, setDetail] = useState<EscalationRow | null>(null);
  const [returning, setReturning] = useState<EscalationRow | null>(null);
  const [returnReason, setReturnReason] = useState('');
  const [returnError, setReturnError] = useState<string | null>(null);
  const [returnSaving, setReturnSaving] = useState(false);

  const load = useCallback(
    async (isRefresh = false) => {
      if (!accountId) return;
      if (isRefresh) setRefreshing(true);

      const queuesRes = await supabase
        .from('atc_queues')
        .select('*')
        .eq('account_id', accountId)
        .order('sort_order', { ascending: true });

      if (queuesRes.error) {
        setMissingMigration(queuesRes.error.code === '42P01');
        if (queuesRes.error.code !== '42P01') {
          console.error('Failed to load ATC queues:', queuesRes.error);
          setError('No se pudieron cargar las colas.');
        }
        setQueues([]);
        setEscalations([]);
        setLoading(false);
        setRefreshing(false);
        return;
      }

      setMissingMigration(false);
      setError(null);
      setQueues((queuesRes.data ?? []) as AtcQueue[]);

      const [escalationsRes, groupsRes] = await Promise.all([
        supabase
          .from('atc_escalations')
          .select(
            '*, queue:atc_queues!atc_escalations_to_queue_fkey(name, color)'
          )
          .eq('account_id', accountId)
          .order('created_at', { ascending: false })
          .limit(200),
        supabase
          .from('user_groups')
          .select('id, name')
          .eq('account_id', accountId)
          .order('name', { ascending: true }),
      ]);

      if (escalationsRes.error) {
        console.error('Failed to load escalations:', escalationsRes.error);
        setError('No se pudieron cargar los escalamientos.');
        setEscalations([]);
      } else {
        const rows = (escalationsRes.data ?? []) as EscalationRow[];
        const conversationIds = rows
          .map((row) => row.conversation_id)
          .filter((id): id is string => Boolean(id));

        if (conversationIds.length > 0) {
          const conversationsRes = await supabase
            .from('conversations')
            .select('id, channel, contact:contacts(name, phone)')
            .in('id', conversationIds);

          if (!conversationsRes.error) {
            const byId = new Map<
              string,
              NonNullable<EscalationRow['conversation']>
            >(
              (conversationsRes.data ?? []).map((conversation) => [
                conversation.id,
                conversation as unknown as NonNullable<
                  EscalationRow['conversation']
                >,
              ])
            );
            for (const row of rows) {
              if (!row.conversation_id) continue;
              row.conversation = byId.get(row.conversation_id) ?? null;
            }
          }
        }

        setEscalations(rows);
      }

      setGroups((groupsRes.data ?? []) as GroupRow[]);
      setLoading(false);
      setRefreshing(false);
    },
    [accountId, supabase]
  );

  useEffect(() => {
    // Se difiere un tick para no encadenar renders durante el montaje;
    // la carga real es asíncrona y actualiza estado al resolver.
    const timer = setTimeout(() => void load(), 0);
    return () => clearTimeout(timer);
  }, [load]);

  const pending = useMemo(
    () => escalations.filter((row) => row.status === 'pending'),
    [escalations]
  );
  const returned = useMemo(
    () => escalations.filter((row) => row.status === 'returned'),
    [escalations]
  );
  const accepted = useMemo(
    () => escalations.filter((row) => row.status === 'accepted'),
    [escalations]
  );

  async function accept(escalation: EscalationRow) {
    setBusyId(escalation.id);
    const { error: rpcError } = await supabase.rpc('atc_accept_escalation', {
      p_escalation_id: escalation.id,
    });
    setBusyId(null);

    if (rpcError) {
      console.error('Failed to accept escalation:', rpcError);
      toast.error(rpcError.message || 'No se pudo aceptar el escalamiento.');
      return;
    }

    toast.success('Caso aceptado. El hilo volvió a la atención activa.');
    void load(true);
  }

  async function submitReturn() {
    if (!returning) return;
    if (returnReason.trim().length < ATC_RETURN_REASON_MIN) {
      setReturnError(
        `Escriba el motivo (mínimo ${ATC_RETURN_REASON_MIN} caracteres).`
      );
      return;
    }

    setReturnSaving(true);
    setReturnError(null);
    const { error: rpcError } = await supabase.rpc('atc_return_escalation', {
      p_escalation_id: returning.id,
      p_reason: returnReason.trim(),
    });
    setReturnSaving(false);

    if (rpcError) {
      console.error('Failed to return escalation:', rpcError);
      setReturnError(rpcError.message || 'No se pudo devolver el caso.');
      return;
    }

    toast.success('Caso devuelto con su motivo.');
    setReturning(null);
    setReturnReason('');
    void load(true);
  }

  async function toggleQueue(queue: AtcQueue, active: boolean) {
    if (!canEditSettings) return;
    const { error: updateError } = await supabase
      .from('atc_queues')
      .update({ active })
      .eq('id', queue.id)
      .eq('account_id', queue.account_id);

    if (updateError) {
      console.error('Failed to update queue:', updateError);
      toast.error('No se pudo actualizar la cola.');
      return;
    }

    setQueues((prev) =>
      prev.map((row) => (row.id === queue.id ? { ...row, active } : row))
    );
  }

  async function setQueueGroup(queue: AtcQueue, groupId: string) {
    if (!canEditSettings) return;
    const next = groupId === 'none' ? null : groupId;

    const { error: updateError } = await supabase
      .from('atc_queues')
      .update({ group_id: next })
      .eq('id', queue.id)
      .eq('account_id', queue.account_id);

    if (updateError) {
      console.error('Failed to update queue group:', updateError);
      toast.error(updateError.message || 'No se pudo asignar el grupo.');
      return;
    }

    setQueues((prev) =>
      prev.map((row) =>
        row.id === queue.id ? { ...row, group_id: next } : row
      )
    );
  }

  if (loading) {
    return (
      <div className="text-muted-foreground flex items-center justify-center py-24">
        <Loader2 className="mr-2 h-5 w-5 animate-spin" />
        Cargando colas…
      </div>
    );
  }

  return (
    <div className="space-y-6 p-4 md:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">
            Colas y escalamientos
          </h1>
          <p className="text-muted-foreground text-sm">
            Acepte o devuelva casos entre N1, Validación de pagos, N2 y Calidad.
            Cada traspaso queda en la bitácora del hilo.
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => void load(true)}
          disabled={refreshing}
        >
          {refreshing ? (
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          ) : (
            <RefreshCw className="mr-2 h-4 w-4" />
          )}
          Actualizar
        </Button>
      </div>

      {missingMigration && (
        <div className="flex items-start gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
          <div>
            <p className="font-medium text-amber-700 dark:text-amber-300">
              Falta la migración 151
            </p>
            <p className="text-muted-foreground">
              Ejecute el SQL de colas en Supabase para habilitar esta pantalla.
            </p>
          </div>
        </div>
      )}

      {error && (
        <div className="border-destructive/40 bg-destructive/10 text-destructive rounded-lg border px-4 py-3 text-sm">
          {error}
        </div>
      )}

      <Tabs defaultValue="pending" className="space-y-4">
        <TabsList className="flex-wrap">
          <TabsTrigger value="pending">
            Pendientes
            <Badge variant="outline" className="ml-2 text-[10px]">
              {pending.length}
            </Badge>
          </TabsTrigger>
          <TabsTrigger value="returned">
            Devueltos
            <Badge variant="outline" className="ml-2 text-[10px]">
              {returned.length}
            </Badge>
          </TabsTrigger>
          <TabsTrigger value="accepted">
            Aceptados
            <Badge variant="outline" className="ml-2 text-[10px]">
              {accepted.length}
            </Badge>
          </TabsTrigger>
          <TabsTrigger value="queues">Colas</TabsTrigger>
        </TabsList>

        <TabsContent value="pending" className="space-y-2">
          {pending.length === 0 ? (
            <EmptyState text="No hay casos esperando en las colas." />
          ) : (
            pending.map((row) => (
              <EscalationCard
                key={row.id}
                row={row}
                busy={busyId === row.id}
                onAccept={() => void accept(row)}
                onReturn={() => {
                  setReturning(row);
                  setReturnReason('');
                  setReturnError(null);
                }}
                onDetail={() => setDetail(row)}
              />
            ))
          )}
        </TabsContent>

        <TabsContent value="returned" className="space-y-2">
          {returned.length === 0 ? (
            <EmptyState text="Todavía no hay rebotes registrados." />
          ) : (
            returned.map((row) => (
              <EscalationCard
                key={row.id}
                row={row}
                onDetail={() => setDetail(row)}
              />
            ))
          )}
        </TabsContent>

        <TabsContent value="accepted" className="space-y-2">
          {accepted.length === 0 ? (
            <EmptyState text="Ningún caso aceptado todavía." />
          ) : (
            accepted.map((row) => (
              <EscalationCard
                key={row.id}
                row={row}
                onDetail={() => setDetail(row)}
              />
            ))
          )}
        </TabsContent>

        <TabsContent value="queues" className="space-y-3">
          {queues.length === 0 ? (
            <EmptyState text="No hay colas. Aplique la migración 151 o cree una." />
          ) : (
            queues.map((queue) => (
              <Card key={queue.id} className="border-border">
                <CardContent className="flex flex-wrap items-center gap-4 p-4">
                  <span
                    className="h-10 w-1 rounded-full"
                    style={{ backgroundColor: queue.color }}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-sm font-medium">{queue.name}</p>
                      <Badge variant="outline" className="text-[10px]">
                        {atcQueueKindLabel(queue.kind)}
                      </Badge>
                      <span className="text-muted-foreground text-[10px]">
                        {queue.code}
                      </span>
                    </div>
                    <p className="text-muted-foreground truncate text-xs">
                      {queue.description || 'Sin descripción'}
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    <Users className="text-muted-foreground h-3.5 w-3.5" />
                    <Select
                      value={queue.group_id ?? 'none'}
                      onValueChange={(value) =>
                        void setQueueGroup(queue, value ?? 'none')
                      }
                      disabled={!canEditSettings}
                    >
                      <SelectTrigger className="bg-background h-8 w-52 text-xs">
                        <SelectValue placeholder="Sin grupo" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">Toda la cuenta</SelectItem>
                        {groups.map((group) => (
                          <SelectItem key={group.id} value={group.id}>
                            {group.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="flex items-center gap-2">
                    <Switch
                      checked={queue.active}
                      onCheckedChange={(checked) =>
                        void toggleQueue(queue, checked)
                      }
                      disabled={!canEditSettings}
                      aria-label={`Activar ${queue.name}`}
                    />
                    <span className="text-muted-foreground text-xs">
                      {queue.active ? 'Activa' : 'Inactiva'}
                    </span>
                  </div>

                  {!canEditSettings && (
                    <span className="text-muted-foreground flex items-center gap-1 text-[11px]">
                      <Settings2 className="h-3 w-3" />
                      Solo administración
                    </span>
                  )}
                </CardContent>
              </Card>
            ))
          )}
        </TabsContent>
      </Tabs>

      {/* Detalle del escalamiento */}
      <Dialog open={Boolean(detail)} onOpenChange={() => setDetail(null)}>
        <DialogContent className="border-border bg-card max-h-[85vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Detalle del escalamiento</DialogTitle>
            <DialogDescription>
              {detail
                ? `${detail.queue?.name ?? 'Cola'} · ${STATUS_LABEL[detail.status]}`
                : null}
            </DialogDescription>
          </DialogHeader>

          {detail && (
            <div className="space-y-4 text-sm">
              <div className="grid grid-cols-2 gap-2">
                <Field label="Contacto">
                  {detail.conversation?.contact?.name ||
                    detail.conversation?.contact?.phone ||
                    '—'}
                </Field>
                <Field label="Canal">
                  {detail.conversation?.channel || '—'}
                </Field>
                <Field label="Creado">
                  {formatDistanceToNow(new Date(detail.created_at), {
                    addSuffix: true,
                    locale: es,
                  })}
                </Field>
                <Field label="Estado">{STATUS_LABEL[detail.status]}</Field>
              </div>

              {detail.note && (
                <Field label="Nota del agente">{detail.note}</Field>
              )}

              {Object.keys(detail.form_data ?? {}).length > 0 && (
                <div className="space-y-2">
                  <p className="text-muted-foreground text-xs font-medium tracking-wide uppercase">
                    Formulario
                  </p>
                  {Object.entries(detail.form_data).map(([key, value]) => (
                    <div
                      key={key}
                      className="border-border/70 rounded-md border px-3 py-2"
                    >
                      <p className="text-muted-foreground text-[11px] tracking-wide uppercase">
                        {key}
                      </p>
                      <p className="break-words whitespace-pre-wrap">
                        {String(value) || '—'}
                      </p>
                    </div>
                  ))}
                </div>
              )}

              {detail.return_reason && (
                <Field label="Motivo del rebote">{detail.return_reason}</Field>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Devolver con motivo */}
      <Dialog
        open={Boolean(returning)}
        onOpenChange={(open) => {
          if (!open) setReturning(null);
        }}
      >
        <DialogContent className="border-border bg-card sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Devolver el caso</DialogTitle>
            <DialogDescription>
              El hilo vuelve a la atención y queda registrado el motivo del
              rebote. Sea concreto: el agente anterior lo va a leer.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-2">
            <Label htmlFor="return-reason">Motivo del rebote</Label>
            <Textarea
              id="return-reason"
              value={returnReason}
              onChange={(event) => setReturnReason(event.target.value)}
              rows={4}
              placeholder="Ej.: el pago ya está aplicado; no requiere validación."
              className="bg-background"
            />
            {returnError && (
              <p className="text-destructive text-xs">{returnError}</p>
            )}
          </div>

          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setReturning(null)}
              disabled={returnSaving}
            >
              Cancelar
            </Button>
            <Button
              onClick={() => void submitReturn()}
              disabled={returnSaving}
              variant="destructive"
            >
              {returnSaving ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <RotateCcw className="mr-2 h-4 w-4" />
              )}
              Devolver
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function EscalationCard({
  row,
  busy,
  onAccept,
  onReturn,
  onDetail,
}: {
  row: EscalationRow;
  busy?: boolean;
  onAccept?: () => void;
  onReturn?: () => void;
  onDetail: () => void;
}) {
  return (
    <Card className="border-border">
      <CardContent className="flex flex-wrap items-center gap-3 p-3">
        <span
          className="h-8 w-1 rounded-full"
          style={{ backgroundColor: row.queue?.color ?? '#94a3b8' }}
        />
        <button
          type="button"
          onClick={onDetail}
          className="min-w-0 flex-1 text-left"
        >
          <div className="flex flex-wrap items-center gap-2">
            <p className="truncate text-sm font-medium">
              {row.conversation?.contact?.name ||
                row.conversation?.contact?.phone ||
                (row.ticket_id ? 'Ticket' : 'Conversación')}
            </p>
            <Badge variant="outline" className={STATUS_TONE[row.status]}>
              {STATUS_LABEL[row.status]}
            </Badge>
          </div>
          <p className="text-muted-foreground truncate text-xs">
            → {row.queue?.name ?? 'Cola'} ·{' '}
            {row.conversation?.channel ?? 'sin canal'} ·{' '}
            {formatDistanceToNow(new Date(row.created_at), {
              addSuffix: true,
              locale: es,
            })}
          </p>
          {row.note && (
            <p className="text-muted-foreground mt-0.5 truncate text-xs">
              {row.note}
            </p>
          )}
        </button>

        {row.status === 'pending' && (
          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" onClick={onDetail}>
              Ver
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={onReturn}
              disabled={busy}
            >
              <RotateCcw className="mr-1 h-3.5 w-3.5" />
              Devolver
            </Button>
            <Button size="sm" onClick={onAccept} disabled={busy}>
              {busy ? (
                <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
              ) : (
                <Check className="mr-1 h-3.5 w-3.5" />
              )}
              Aceptar
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function EmptyState({ text }: { text: string }) {
  return (
    <div className="border-border text-muted-foreground rounded-lg border border-dashed px-4 py-10 text-center text-sm">
      {text}
    </div>
  );
}

function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="border-border/70 rounded-md border px-3 py-2">
      <p className="text-muted-foreground text-[11px] tracking-wide uppercase">
        {label}
      </p>
      <p className="break-words">{children}</p>
    </div>
  );
}
