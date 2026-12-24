// ============================================================
// Identificador de sesión de navegador (dispositivo).
//
// Se guarda en localStorage para sobrevivir recargas y compartirse
// entre pestañas del mismo origen. En cada login exitoso se genera
// uno nuevo (`resetClientSessionId`) para que el registro de sesión
// detecte el dispositivo como una sesión nueva y revoque las demás.
// ============================================================

export const CLIENT_SESSION_KEY = "wacrm:client-session-id";
export const SESSION_CHANGED_EVENT = "wacrm:session-changed";

let memoryFallback: string | null = null;

export function newClientSessionId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  // Fallback para entornos sin crypto.randomUUID (muy antiguos).
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (char) => {
    const rnd = (Math.random() * 16) | 0;
    const value = char === "x" ? rnd : (rnd & 0x3) | 0x8;
    return value.toString(16);
  });
}

export function getClientSessionId(): string | null {
  try {
    return window.localStorage.getItem(CLIENT_SESSION_KEY) ?? memoryFallback;
  } catch {
    return memoryFallback;
  }
}

export function getOrCreateClientSessionId(): string {
  const existing = getClientSessionId();
  if (existing) return existing;
  return resetClientSessionId();
}

/** Genera un id nuevo, lo persiste y notifica a otras pestañas. */
export function resetClientSessionId(): string {
  const fresh = newClientSessionId();
  memoryFallback = fresh;
  try {
    window.localStorage.setItem(CLIENT_SESSION_KEY, fresh);
    window.dispatchEvent(new Event(SESSION_CHANGED_EVENT));
  } catch {
    // localStorage bloqueado: se conserva en memoria.
  }
  return fresh;
}

export function clearClientSessionId(): void {
  memoryFallback = null;
  try {
    window.localStorage.removeItem(CLIENT_SESSION_KEY);
  } catch {
    // nada
  }
}
