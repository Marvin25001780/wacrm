'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Clock3 } from 'lucide-react';

import { useAuth } from '@/hooks/use-auth';
import { getOrCreateClientSessionId } from '@/lib/auth/session-client';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';

/** Cierre automático tras 60 minutos sin actividad. */
export const IDLE_TIMEOUT_MS = 60 * 60 * 1000;
/** Aviso con cuenta regresiva 60 segundos antes del cierre. */
export const IDLE_WARNING_BEFORE_MS = 60 * 1000;
/** Latido de sesión y detección de revocación remota. */
const HEARTBEAT_MS = 60 * 1000;
const ACTIVITY_STORAGE_KEY = 'wacrm:last-activity-at';
const ACTIVITY_WRITE_THROTTLE_MS = 5_000;
const LOGOUT_REASON_KEY = 'wacrm:logout-reason';

type JSONBody = Record<string, unknown> | null;

async function readJson(response: Response): Promise<JSONBody> {
  return response.json().catch(() => null);
}

/**
 * Guardián de sesión montado en las zonas autenticadas (CRM y POS).
 *
 *  - Registra la sesión en `user_sessions` (dispositivo, IP, ubicación)
 *    y revoca las demás sesiones activas del usuario: sesión única.
 *  - Late cada minuto; si la sesión fue revocada en otro lugar, cierra
 *    la sesión local y manda al login.
 *  - Cierra la sesión tras 60 minutos sin actividad, con aviso de 60 s.
 */
export function SessionSecurityGuard() {
  const { user, signOut } = useAuth();
  const [warning, setWarning] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(60);
  const lastActivityRef = useRef<number>(0);
  const expiredRef = useRef(false);

  const forceSignOut = useCallback(
    async (reason: string, notify: boolean) => {
      if (notify) {
        try {
          sessionStorage.setItem(LOGOUT_REASON_KEY, reason);
        } catch {
          // sin sessionStorage: el cierre ocurre igual
        }
        toast.info('Tu sesión se cerró porque se inició sesión en otro dispositivo.');
      }
      await signOut();
    },
    [signOut],
  );

  // Registro de sesión + latido + revocación remota.
  useEffect(() => {
    if (!user?.id) return;
    let cancelled = false;
    const clientId = getOrCreateClientSessionId();

    let registerPromise: Promise<void> | null = null;
    const register = () => {
      if (registerPromise) return registerPromise;
      registerPromise = (async () => {
        try {
          const res = await fetch('/api/auth/sessions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ client_session_id: clientId }),
            cache: 'no-store',
          });
          if (!cancelled && res.status === 409) {
            const data = await readJson(res);
            if (data?.active === false) {
              await forceSignOut('revoked', true);
            }
          }
        } catch {
          // Red caída: el próximo latido reintenta.
        }
      })().finally(() => {
        registerPromise = null;
      });
      return registerPromise;
    };

    const heartbeat = async () => {
      try {
        const res = await fetch('/api/auth/sessions/heartbeat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ client_session_id: clientId }),
          cache: 'no-store',
        });
        if (cancelled) return;
        if (res.status === 404) {
          await register();
          return;
        }
        const data = await readJson(res);
        if (data && data.active === false) {
          await forceSignOut('revoked', true);
        }
      } catch {
        // Red caída: no se cierra la sesión local.
      }
    };

    void register();
    const interval = window.setInterval(() => void heartbeat(), HEARTBEAT_MS);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void heartbeat();
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      cancelled = true;
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [user?.id, forceSignOut]);

  // Inactividad de 60 minutos con aviso de 60 segundos.
  useEffect(() => {
    if (!user?.id) return;
    expiredRef.current = false;

    try {
      const stored = Number(window.localStorage.getItem(ACTIVITY_STORAGE_KEY));
      const now = Date.now();
      if (Number.isFinite(stored) && stored <= now && now - stored < IDLE_TIMEOUT_MS) {
        lastActivityRef.current = stored;
      } else {
        lastActivityRef.current = now;
        window.localStorage.setItem(ACTIVITY_STORAGE_KEY, String(now));
      }
    } catch {
      lastActivityRef.current = Date.now();
    }

    let lastWrite = 0;
    const markActivity = () => {
      const now = Date.now();
      lastActivityRef.current = now;
      if (now - lastWrite >= ACTIVITY_WRITE_THROTTLE_MS) {
        lastWrite = now;
        try {
          window.localStorage.setItem(ACTIVITY_STORAGE_KEY, String(now));
        } catch {
          // localStorage bloqueado
        }
      }
      setWarning(false);
    };

    const events: Array<keyof WindowEventMap> = [
      'pointerdown',
      'keydown',
      'mousemove',
      'wheel',
      'touchstart',
      'scroll',
    ];
    for (const name of events) {
      window.addEventListener(name, markActivity, { passive: true });
    }

    const onStorage = (event: StorageEvent) => {
      if (event.key !== ACTIVITY_STORAGE_KEY || !event.newValue) return;
      const value = Number(event.newValue);
      if (Number.isFinite(value) && value > lastActivityRef.current) {
        lastActivityRef.current = value;
        setWarning(false);
      }
    };
    window.addEventListener('storage', onStorage);

    const tick = () => {
      const idle = Date.now() - lastActivityRef.current;
      if (idle >= IDLE_TIMEOUT_MS) {
        if (expiredRef.current) return;
        expiredRef.current = true;
        try {
          sessionStorage.setItem(LOGOUT_REASON_KEY, 'inactivity');
        } catch {
          // nada
        }
        void signOut('inactivity');
        return;
      }
      if (idle >= IDLE_TIMEOUT_MS - IDLE_WARNING_BEFORE_MS) {
        setWarning(true);
        setSecondsLeft(Math.max(1, Math.ceil((IDLE_TIMEOUT_MS - idle) / 1000)));
      } else {
        setWarning(false);
      }
    };
    const interval = window.setInterval(tick, 1_000);
    tick();

    return () => {
      window.clearInterval(interval);
      for (const name of events) {
        window.removeEventListener(name, markActivity);
      }
      window.removeEventListener('storage', onStorage);
    };
  }, [user?.id, signOut]);

  if (!user) return null;

  const stayConnected = () => {
    const now = Date.now();
    lastActivityRef.current = now;
    try {
      window.localStorage.setItem(ACTIVITY_STORAGE_KEY, String(now));
    } catch {
      // nada
    }
    setWarning(false);
  };

  const signOutNow = () => {
    void signOut('sign_out');
  };

  return (
    <Dialog open={warning} onOpenChange={() => {}}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Clock3 className="size-4 text-primary" />
            Tu sesión está por cerrarse
          </DialogTitle>
          <DialogDescription>
            Por inactividad, la sesión se cerrará en{' '}
            <strong>{secondsLeft} s</strong>. Si deseas continuar, elige
            «Seguir conectado».
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={signOutNow}>
            Cerrar sesión ahora
          </Button>
          <Button type="button" onClick={stayConnected}>
            Seguir conectado
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
