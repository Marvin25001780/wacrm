"use client";

import { useState } from "react";

// Formulario público de la landing. Crea el contacto y el lead en el
// CRM mediante /api/public/lead (ver esa ruta para la validación).

type Status = "idle" | "sending" | "sent" | "error";

const inputClass =
  "w-full border border-brand-ink/25 bg-brand-paper px-3.5 py-3 text-sm text-brand-ink outline-none transition-colors placeholder:text-brand-ink/60 focus:border-brand-teal-deep focus:ring-2 focus:ring-brand-teal-deep/15";

export function ContactForm() {
  const [status, setStatus] = useState<Status>("idle");
  const [error, setError] = useState("");

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (status === "sending") return;

    const form = new FormData(event.currentTarget);
    const payload = {
      name: String(form.get("name") ?? ""),
      phone: String(form.get("phone") ?? ""),
      email: String(form.get("email") ?? ""),
      company: String(form.get("company") ?? ""),
      message: String(form.get("message") ?? ""),
      website: String(form.get("website") ?? ""),
    };

    setStatus("sending");
    setError("");

    try {
      const res = await fetch("/api/public/lead", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };

      if (!res.ok) {
        setError(json.error || "No se pudo enviar. Inténtalo de nuevo.");
        setStatus("error");
        return;
      }

      setStatus("sent");
      event.currentTarget.reset();
    } catch {
      setError("No se pudo conectar. Revisa tu conexión e inténtalo otra vez.");
      setStatus("error");
    }
  }

  if (status === "sent") {
    return (
      <div className="flex h-full flex-col items-start justify-center border border-brand-ink/25 bg-brand-sheet p-8 sm:p-10">
        <span className="border border-brand-teal-deep/50 px-2.5 py-1 font-mono text-[9px] font-semibold uppercase tracking-[0.16em] text-brand-teal-deep">
          Recibido
        </span>
        <h3 className="mt-5 max-w-[18ch] font-editorial text-[26px] font-medium leading-[1.06] tracking-[-0.015em] text-brand-ink">
          Recibimos sus datos
        </h3>
        <p className="mt-3 max-w-[46ch] text-sm leading-relaxed text-brand-ink/65">
          Un asesor le contactará por teléfono o correo. Si prefiere adelantar,
          escriba a contacto@nexusbpo.space.
        </p>
        <a
          className="mt-6 inline-flex items-center gap-2 border-b border-brand-ink/40 pb-1 text-[12px] font-semibold text-brand-ink transition-colors hover:border-brand-teal-deep hover:text-brand-teal-deep"
          href="https://wa.me/584222433946"
          rel="noreferrer"
          target="_blank"
        >
          Escribir por WhatsApp
        </a>
      </div>
    );
  }

  return (
    <form
      className="border border-brand-ink/25 bg-brand-sheet p-5 sm:p-7"
      onSubmit={handleSubmit}
    >
      <div className="mb-6 flex items-baseline justify-between gap-4 border-b border-brand-ink/20 pb-3">
        <p className="font-mono text-[9px] uppercase tracking-[0.12em] text-brand-ink/65">
          Solicitud de demostración
        </p>
        <p className="font-mono text-[9px] uppercase tracking-[0.08em] text-brand-ink/30">
          * obligatorio
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <label className="flex flex-col gap-1.5">
          <span className="font-mono text-[9px] uppercase tracking-[0.1em] text-brand-ink/65">
            Nombre *
          </span>
          <input
            autoComplete="name"
            className={inputClass}
            maxLength={120}
            minLength={2}
            name="name"
            placeholder="Tu nombre"
            required
          />
        </label>

        <label className="flex flex-col gap-1.5">
          <span className="font-mono text-[9px] uppercase tracking-[0.1em] text-brand-ink/65">
            Teléfono *
          </span>
          <input
            autoComplete="tel"
            className={inputClass}
            inputMode="tel"
            maxLength={40}
            name="phone"
            placeholder="+58 414 1234567"
            required
          />
        </label>

        <label className="flex flex-col gap-1.5">
          <span className="font-mono text-[9px] uppercase tracking-[0.1em] text-brand-ink/65">
            Correo
          </span>
          <input
            autoComplete="email"
            className={inputClass}
            maxLength={200}
            name="email"
            placeholder="tu@empresa.com"
            type="email"
          />
        </label>

        <label className="flex flex-col gap-1.5">
          <span className="font-mono text-[9px] uppercase tracking-[0.1em] text-brand-ink/65">
            Empresa
          </span>
          <input
            autoComplete="organization"
            className={inputClass}
            maxLength={160}
            name="company"
            placeholder="Nombre de tu empresa"
          />
        </label>
      </div>

      <label className="mt-4 flex flex-col gap-1.5">
        <span className="font-mono text-[9px] uppercase tracking-[0.1em] text-brand-ink/65">
          ¿Qué necesita?
        </span>
        <textarea
          className={inputClass}
          maxLength={2000}
          name="message"
          placeholder="Cuéntenos cuántos deudores gestiona y qué quiere ordenar."
          rows={4}
        />
      </label>

      {/* Honeypot: invisible para personas, tentador para bots. */}
      <input
        aria-hidden="true"
        autoComplete="off"
        className="hidden"
        name="website"
        tabIndex={-1}
        type="text"
      />

      {status === "error" ? (
        <p className="mt-4 border border-brand-oxide/40 bg-brand-oxide/5 px-3 py-2 text-xs text-brand-oxide">
          {error}
        </p>
      ) : null}

      <button
        className="group mt-5 inline-flex w-full items-center justify-between bg-brand-ink px-5 py-3.5 text-sm font-semibold text-brand-paper transition-colors hover:bg-brand-teal-deep disabled:cursor-not-allowed disabled:opacity-70"
        disabled={status === "sending"}
        type="submit"
      >
        {status === "sending" ? "Enviando..." : "Solicitar información"}
        <svg
          aria-hidden="true"
          className="h-4 w-4 transition-transform group-hover:translate-x-1"
          fill="none"
          stroke="currentColor"
          viewBox="0 0 24 24"
        >
          <path
            d="M4 12h15m-5.5-5.5L19 12l-5.5 5.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="1.5"
          />
        </svg>
      </button>

      <p className="mt-3 text-[10px] leading-relaxed text-brand-ink/65">
        Al enviar acepta la{" "}
        <a
          className="border-b border-brand-ink/30 pb-0.5 underline-offset-2 hover:border-brand-teal-deep hover:text-brand-teal-deep"
          href="/privacidad"
        >
          Política de Privacidad
        </a>
        . Usamos sus datos solo para contactarle.
      </p>
    </form>
  );
}
