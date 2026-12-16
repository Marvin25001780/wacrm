"use client";

// ============================================================
// Drenaje de SMS entrantes desde la bandeja.
//
// textbee guarda los SMS recibidos en su nube; el CRM los copia a
// `messages` solo cuando alguien llama a /api/sms/received (la página
// de SMS lo hacía cada 15 s) o al cron externo. Si nadie tenía la
// página de SMS abierta, la respuesta del cliente nunca aparecía en la
// bandeja.
//
// Este hook hace ese drenaje mientras hay una bandeja abierta (inbox o
// consola de cobranza). Es idempotente: `syncInboundSms` deduplica por
// `message_id`, y `sessionStorage` evita que dos paneles abiertos en el
// mismo navegador dupliquen la llamada al gateway.
// ============================================================

import { useEffect } from "react";

const LAST_DRAIN_KEY = "sms-drain-at";
const DRAIN_INTERVAL_MS = 60_000;
/** Margen para no llamar dos veces seguidas al cambiar de pantalla. */
const MIN_GAP_MS = 20_000;

async function drainSms(): Promise<void> {
  try {
    const last = Number(sessionStorage.getItem(LAST_DRAIN_KEY) ?? 0);
    if (Number.isFinite(last) && Date.now() - last < MIN_GAP_MS) return;
    sessionStorage.setItem(LAST_DRAIN_KEY, String(Date.now()));
  } catch {
    // storage bloqueado (modo privado): se drena igual.
  }

  try {
    await fetch("/api/sms/received", { method: "POST" });
  } catch {
    // Best-effort: la próxima pasada o el webhook lo recuperan.
  }
}

/**
 * Mantiene al día los SMS entrantes mientras la bandeja está abierta.
 * No pinta nada ni devuelve estado: la fila nueva llega por realtime.
 */
export function useSmsDrain(enabled = true): void {
  useEffect(() => {
    if (!enabled) return;

    let cancelled = false;
    const run = () => {
      if (cancelled || document.visibilityState !== "visible") return;
      void drainSms();
    };

    run();
    const timer = window.setInterval(run, DRAIN_INTERVAL_MS);
    document.addEventListener("visibilitychange", run);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", run);
    };
  }, [enabled]);
}
