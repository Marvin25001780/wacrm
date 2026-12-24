'use client';

// ============================================================
// Historial de entregas de webhooks salientes y reintento manual.
//
// Lista las últimas entregas (GET /api/webhooks/deliveries), muestra
// estado, intentos, código HTTP, error y próximo reintento, y permite
// reintentar a mano una entrega fallida o pendiente. Solo admin/owner.
// ============================================================

import { useCallback, useEffect, useState } from 'react';
import { format } from 'date-fns';
import { es } from 'date-fns/locale';
import { toast } from 'sonner';
import {
  AlertTriangle,
  History,
  Loader2,
  RefreshCw,
  RotateCcw,
} from 'lucide-react';

import { useAuth } from '@/hooks/use-auth';
import { canEditSettings } from '@/lib/auth/roles';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { cn } from '@/lib/utils';

interface DeliveryRow {
  id: string;
  endpoint_id: string | null;
  endpoint_url: string;
  event: string;
  status: 'pending' | 'success' | 'failed';
  attempt_count: number;
  max_attempts: number;
  next_attempt_at: string | null;
  last_attempt_at: string | null;
  last_status_code: number | null;
  last_error: string | null;
  delivered_at: string | null;
  created_at: string;
  updated_at: string;
}

type DeliveryStatus = DeliveryRow['status'];

interface Summary {
  pending: number;
  failed: number;
  success: number;
}

const EVENT_LABEL: Record<string, string> = {
  'message.received': 'Mensaje recibido',
  'message.status_updated': 'Estado de mensaje',
  'conversation.created': 'Conversación creada',
};

const STATUS_META: Record<DeliveryStatus, { label: string; className: string }> = {
  success: {
    label: 'Entregada',
    className:
      'border-emerald-300/60 bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-400',
  },
  pending: {
    label: 'Pendiente',
    className:
      'border-amber-300/60 bg-amber-50 text-amber-800 dark:bg-amber-950/30 dark:text-amber-200',
  },
  failed: {
    label: 'Fallida',
    className:
      'border-red-300/60 bg-red-50 text-red-700 dark:bg-red-950/30 dark:text-destructive',
  },
};

const FILTERS: { value: 'all' | DeliveryStatus; label: string }[] = [
  { value: 'all', label: 'Todos los estados' },
  { value: 'pending', label: 'Pendientes / reintentando' },
  { value: 'failed', label: 'Fallidas' },
  { value: 'success', label: 'Entregadas' },
];

function formatDate(iso: string | null): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return format(date, 'd MMM HH:mm:ss', { locale: es });
}

function statusLabel(row: DeliveryRow): string {
  if (row.status === 'pending' && row.attempt_count > 0) {
    return `Reintentando (${row.attempt_count}/${row.max_attempts})`;
  }
  if (row.status === 'pending') return 'Pendiente';
  return STATUS_META[row.status].label;
}

export function WebhookDeliveriesPanel() {
  const { accountRole, profileLoading } = useAuth();
  const isAdmin = accountRole ? canEditSettings(accountRole) : false;

  const [deliveries, setDeliveries] = useState<DeliveryRow[]>([]);
  const [summary, setSummary] = useState<Summary>({
    pending: 0,
    failed: 0,
    success: 0,
  });
  const [migrationMissing, setMigrationMissing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [statusFilter, setStatusFilter] = useState<'all' | DeliveryStatus>('all');
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(
    async (silent = false) => {
      if (!isAdmin) {
        setLoading(false);
        return;
      }
      if (silent) setRefreshing(true);
      try {
        const params = new URLSearchParams({ limit: '40' });
        if (statusFilter !== 'all') params.set('status', statusFilter);
        const res = await fetch(`/api/webhooks/deliveries?${params.toString()}`, {
          cache: 'no-store',
        });
        const json = (await res.json().catch(() => null)) as
          | {
              deliveries?: DeliveryRow[];
              summary?: Summary;
              migrationMissing?: boolean;
              error?: string;
            }
          | null;
        if (!res.ok) {
          toast.error(json?.error ?? 'No se pudo cargar el historial de entregas.');
          return;
        }
        setDeliveries(Array.isArray(json?.deliveries) ? json!.deliveries! : []);
        setSummary(
          json?.summary ?? { pending: 0, failed: 0, success: 0 }
        );
        setMigrationMissing(Boolean(json?.migrationMissing));
      } catch {
        toast.error('Sin conexión: no se pudo cargar el historial de entregas.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [isAdmin, statusFilter]
  );

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  useEffect(() => {
    if (!isAdmin) return;
    const interval = window.setInterval(() => void load(true), 20_000);
    return () => window.clearInterval(interval);
  }, [isAdmin, load]);

  const retry = async (row: DeliveryRow) => {
    setBusyId(row.id);
    try {
      const res = await fetch(`/api/webhooks/deliveries/${row.id}/retry`, {
        method: 'POST',
      });
      const json = (await res.json().catch(() => null)) as
        | {
            ok?: boolean;
            error?: string;
            delivery?: { error?: string | null; status_code?: number | null };
          }
        | null;
      if (!res.ok) {
        toast.error(json?.error ?? 'No se pudo reintentar la entrega.');
      } else if (json?.ok) {
        toast.success(
          json.delivery?.status_code
            ? `Entrega correcta (HTTP ${json.delivery.status_code})`
            : 'Entrega correcta'
        );
      } else {
        toast.error(
          json?.delivery?.error ??
            json?.error ??
            'La entrega volvió a fallar; quedó en la cola de reintentos.'
        );
      }
      await load(true);
    } catch {
      toast.error('Sin conexión: no se pudo reintentar la entrega.');
    } finally {
      setBusyId(null);
    }
  };

  if (profileLoading) return null;
  if (!isAdmin) return null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-medium text-foreground">
            <History className="size-4 text-muted-foreground" />
            Entregas y reintentos
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">
            Historial de los webhooks salientes. Si un endpoint falla, se
            reintenta automáticamente con espera creciente (1, 5, 15 y 60 min;
            5 intentos) y aquí puede reintentar antes.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={statusFilter}
            onChange={(event) =>
              setStatusFilter(event.target.value as 'all' | DeliveryStatus)
            }
            className="h-8 rounded-lg border border-input bg-transparent px-2.5 text-xs text-foreground outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
            aria-label="Filtrar entregas por estado"
          >
            {FILTERS.map((filter) => (
              <option key={filter.value} value={filter.value}>
                {filter.label}
              </option>
            ))}
          </select>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void load(true)}
            disabled={refreshing}
          >
            <RefreshCw
              className={cn('size-3.5 mr-1.5', refreshing && 'animate-spin')}
            />
            Actualizar
          </Button>
        </div>
      </div>

      {migrationMissing ? (
        <div className="flex items-start gap-3 rounded-xl border border-amber-300/60 bg-amber-50 p-4 text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <p className="text-xs">
            Falta aplicar la migración 162_webhook_deliveries.sql: el historial
            y los reintentos todavía no están disponibles.
          </p>
        </div>
      ) : null}

      <div className="flex flex-wrap gap-2 text-xs">
        <span className="rounded-full bg-amber-500/10 px-2.5 py-1 font-medium text-amber-700 dark:text-amber-300">
          {summary.pending} en cola o reintento
        </span>
        <span className="rounded-full bg-red-500/10 px-2.5 py-1 font-medium text-red-700 dark:text-red-300">
          {summary.failed} fallidas
        </span>
        <span className="rounded-full bg-emerald-500/10 px-2.5 py-1 font-medium text-emerald-700 dark:text-emerald-300">
          {summary.success} entregadas
        </span>
      </div>

      {loading ? (
        <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          Cargando entregas…
        </div>
      ) : deliveries.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {migrationMissing
            ? 'Sin historial disponible.'
            : 'Aún no hay entregas registradas para este filtro.'}
        </p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Fecha</TableHead>
                <TableHead>Evento</TableHead>
                <TableHead>Destino</TableHead>
                <TableHead>Estado</TableHead>
                <TableHead>Intentos</TableHead>
                <TableHead>Detalle</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {deliveries.map((row) => (
                <TableRow key={row.id}>
                  <TableCell className="whitespace-nowrap text-xs tabular-nums">
                    {formatDate(row.created_at)}
                  </TableCell>
                  <TableCell className="text-xs">
                    {EVENT_LABEL[row.event] ?? row.event}
                  </TableCell>
                  <TableCell className="max-w-[220px]">
                    <p className="truncate text-xs" title={row.endpoint_url}>
                      {row.endpoint_url}
                    </p>
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant="outline"
                      className={cn(
                        'px-2 py-0 text-[11px]',
                        STATUS_META[row.status].className
                      )}
                    >
                      {statusLabel(row)}
                    </Badge>
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-xs tabular-nums">
                    {row.attempt_count}/{row.max_attempts}
                  </TableCell>
                  <TableCell className="max-w-[280px] text-xs">
                    {row.last_status_code != null ? (
                      <p className="text-foreground">
                        HTTP {row.last_status_code}
                      </p>
                    ) : null}
                    {row.last_error ? (
                      <p
                        className="truncate text-[11px] text-red-700 dark:text-destructive"
                        title={row.last_error}
                      >
                        {row.last_error}
                      </p>
                    ) : null}
                    {row.status === 'pending' && row.next_attempt_at ? (
                      <p className="text-[11px] text-muted-foreground">
                        Próximo intento: {formatDate(row.next_attempt_at)}
                      </p>
                    ) : null}
                    {row.status === 'success' && row.delivered_at ? (
                      <p className="text-[11px] text-muted-foreground">
                        Entregada: {formatDate(row.delivered_at)}
                      </p>
                    ) : null}
                  </TableCell>
                  <TableCell>
                    {row.status !== 'success' ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => void retry(row)}
                        disabled={busyId === row.id}
                      >
                        {busyId === row.id ? (
                          <Loader2 className="size-3.5 animate-spin" />
                        ) : (
                          <RotateCcw className="size-3.5" />
                        )}
                        Reintentar
                      </Button>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
