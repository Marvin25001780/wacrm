'use client';

import { useState } from 'react';
import { MessageCircle, X } from 'lucide-react';

// ============================================================
// Launcher flotante de webchat para la landing pública.
//
// Carga `/chatear` en un iframe (mismo origen) para que el visitante
// hable con el widget real sin salir de la página. El token del
// widget se resuelve en el servidor vía /chatear.
// ============================================================

export function WebchatLauncher() {
  const [open, setOpen] = useState(false);

  return (
    <>
      {open ? (
        <section
          aria-label="Chat en vivo de Nexus BPO"
          className="fixed bottom-20 left-5 z-50 h-[min(640px,calc(100vh-6.5rem))] w-[min(400px,calc(100vw-2.5rem))] overflow-hidden rounded-2xl border border-brand-ink/15 bg-brand-paper shadow-[0_24px_60px_-20px_rgba(18,38,61,0.65)]"
        >
          <iframe
            className="h-full w-full border-0"
            loading="lazy"
            src="/chatear"
            title="Chat en vivo de Nexus BPO"
          />
        </section>
      ) : null}

      <button
        aria-expanded={open}
        aria-label={open ? 'Cerrar chat en vivo' : 'Abrir chat en vivo'}
        className="fixed bottom-5 left-5 z-50 inline-flex h-12 items-center justify-center gap-2 rounded-full border border-brand-ink/15 bg-brand-paper px-4 text-[12px] font-semibold text-brand-ink shadow-[0_14px_28px_-14px_rgba(18,38,61,0.6)] transition-transform hover:scale-105"
        onClick={() => setOpen((value) => !value)}
        type="button"
      >
        {open ? (
          <X className="h-5 w-5" />
        ) : (
          <MessageCircle className="h-5 w-5 text-brand-teal-deep" />
        )}
        <span className="hidden sm:inline">
          {open ? 'Cerrar chat' : 'Chat en vivo'}
        </span>
      </button>
    </>
  );
}
