'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import {
  Loader2,
  LogOut,
  Monitor,
  RefreshCw,
  Smartphone,
  Tablet,
  Globe,
} from 'lucide-react';

import { useAuth } from '@/hooks/use-auth';
import { createClient } from '@/lib/supabase/client';
import { getClientSessionId, clearClientSessionId } from '@/lib/auth/session-client';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';

interface UserSessionRow {
  id: string;
  device_label: string;
  browser: string | null;
  os: string | null;
  device_type: string | null;
  ip: string | null;
  city: string | null;
  region: string | null;
  country: string | null;
  created_at: string;
  last_seen_at: string;
  revoked_at: string | null;
  revoked_reason: string | null;
  is_current: boolean;
  active: boolean;
}

const DATE_FORMAT = new Intl.DateTimeFormat('es-VE', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'America/Caracas',
});

function formatDate(iso: string | null): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return DATE_FORMAT.format(date);
}

function locationLine(row: UserSessionRow): string {
  const place = [row.city, row.region, row.country]
    .filter((part): part is string => Boolean(part && part.trim()))
    .join(', ');
  if (place && row.ip) return `${place} · IP ${row.ip}`;
  if (place) return place;
  if (row.ip) return `IP ${row.ip}`;
  return 'Sin IP registrada';
}

function DeviceIcon({ type }: { type: string | null }) {
  const className = 'size-4 shrink-0 text-muted-foreground';
  if (type === 'mobile') return <Smartphone className={className} />;
  if (type === 'tablet') return <Tablet className={className} />;
  if (type === 'desktop') return <Monitor className={className} />;
  return <Globe className={className} />;
}

function statusMeta(row: UserSessionRow): { label: string; className: string } {
  if (row.revoked_at) {
    return { label: 'Cerrada', className: 'bg-muted text-muted-foreground' };
  }
  if (row.is_current) {
    return {
      label: 'Este dispositivo',
      className: 'bg-primary/10 text-primary',
    };
  }
  const age = Date.now() - new Date(row.last_seen_at).getTime();
  if (Number.isFinite(age) && age < 10 * 60 * 1000) {
    return {
      label: 'Activa',
      className: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
    };
  }
  return { label: 'Sin actividad reciente', className: 'bg-muted text-muted-foreground' };
}

export function SessionsCard() {
  const supabase = createClient();
  const router = useRouter();
  const { signOut } = useAuth();
  const [sessions, setSessions] = useState<UserSessionRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [globalOpen, setGlobalOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const loadSessions = useCallback(async () => {
    try {
      const current = getClientSessionId() ?? '';
      const res = await fetch(
        `/api/auth/sessions?current=${encodeURIComponent(current)}`,
        { cache: 'no-store' },
      );
      if (!res.ok) throw new Error('fetch failed');
      const data = await res.json();
      setSessions(Array.isArray(data.sessions) ? data.sessions : []);
    } catch {
      toast.error('No se pudieron cargar las sesiones.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const initial = window.setTimeout(() => void loadSessions(), 0);
    const interval = window.setInterval(() => void loadSessions(), 60_000);
    return () => {
      window.clearTimeout(initial);
      window.clearInterval(interval);
    };
  }, [loadSessions]);

  const revokeSession = async (row: UserSessionRow) => {
    setRevokingId(row.id);
    try {
      const res = await fetch(`/api/auth/sessions/${row.id}`, {
        method: 'DELETE',
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        toast.error(data?.error ?? 'No se pudo cerrar la sesión.');
        return;
      }

      if (row.is_current) {
        await signOut();
        return;
      }

      toast.success('Sesión cerrada en ese dispositivo.');
      await loadSessions();
    } catch {
      toast.error('No se pudo cerrar la sesión.');
    } finally {
      setRevokingId(null);
    }
  };

  const onConfirmGlobal = async () => {
    setSigningOut(true);
    try {
      const current = getClientSessionId();
      if (current) {
        await Promise.all([
          fetch('/api/auth/sessions/revoke-others', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ current_client_session_id: current }),
          }).catch(() => {}),
          fetch('/api/auth/sessions/heartbeat', {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              client_session_id: current,
              reason: 'sign_out',
            }),
            keepalive: true,
          }).catch(() => {}),
        ]);
      }
      // scope: 'global' revokes every refresh token for this user
      // across all devices; the next auth-state change on this tab
      // triggers the usual redirect.
      const { error } = await supabase.auth.signOut({ scope: 'global' });
      if (error) {
        toast.error(`No se pudo cerrar la sesión: ${error.message}`);
        return;
      }
      clearClientSessionId();
      router.replace('/login');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error desconocido';
      toast.error(msg);
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <>
      <Card>
        <CardHeader>
          <div className="flex items-start justify-between gap-3">
            <div>
              <CardTitle className="flex items-center gap-2 text-foreground">
                <LogOut className="size-4 text-primary" />
                Dispositivos y sesiones
              </CardTitle>
              <CardDescription className="text-muted-foreground">
                Dónde se ha iniciado sesión en tu cuenta, con IP y última
                actividad. Solo hay una sesión activa a la vez: al entrar desde
                otro dispositivo, la anterior se cierra automáticamente. Tras 60
                minutos sin actividad la sesión se cierra sola.
              </CardDescription>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => void loadSessions()}
              disabled={loading}
              aria-label="Actualizar sesiones"
            >
              <RefreshCw className={loading ? 'size-4 animate-spin' : 'size-4'} />
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {loading ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              Cargando sesiones…
            </div>
          ) : sessions.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Aún no hay sesiones registradas.
            </p>
          ) : (
            <ul className="max-h-96 divide-y divide-border overflow-y-auto rounded-lg border">
              {sessions.map((row) => {
                const status = statusMeta(row);
                return (
                  <li
                    key={row.id}
                    className="flex flex-col gap-2 p-3 sm:flex-row sm:items-start sm:justify-between"
                  >
                    <div className="flex min-w-0 items-start gap-3">
                      <div className="mt-0.5 rounded-md bg-muted p-1.5">
                        <DeviceIcon type={row.device_type} />
                      </div>
                      <div className="min-w-0 space-y-0.5 text-sm">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium text-foreground">
                            {row.device_label || 'Dispositivo'}
                          </span>
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${status.className}`}
                          >
                            {status.label}
                          </span>
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {locationLine(row)}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          Inicio: {formatDate(row.created_at)} · Última
                          actividad: {formatDate(row.last_seen_at)}
                        </p>
                        {row.revoked_at ? (
                          <p className="text-xs text-muted-foreground">
                            Cerrada: {formatDate(row.revoked_at)}
                          </p>
                        ) : null}
                      </div>
                    </div>
                    {row.active ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => void revokeSession(row)}
                        disabled={revokingId === row.id}
                      >
                        {revokingId === row.id ? (
                          <Loader2 className="size-3.5 animate-spin" />
                        ) : null}
                        Cerrar
                      </Button>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}

          <Button
            type="button"
            variant="outline"
            onClick={() => setGlobalOpen(true)}
          >
            <LogOut className="size-4" />
            Cerrar sesión en todos los dispositivos
          </Button>
        </CardContent>
      </Card>

      <Dialog open={globalOpen} onOpenChange={setGlobalOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>¿Cerrar sesión en todas partes?</DialogTitle>
            <DialogDescription>
              Todos los dispositivos con sesión iniciada en esta cuenta se
              cerrarán y deberán iniciar sesión de nuevo. Serás redirigido a la
              página de inicio de sesión.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              onClick={() => setGlobalOpen(false)}
              disabled={signingOut}
            >
              Cancelar
            </Button>
            <Button type="button" onClick={onConfirmGlobal} disabled={signingOut}>
              {signingOut ? (
                <>
                  <Loader2 className="size-4 animate-spin" />
                  Cerrando sesión…
                </>
              ) : (
                'Cerrar sesión en todas partes'
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
