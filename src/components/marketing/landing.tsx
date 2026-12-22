import Image from "next/image";
import Link from "next/link";
import type { ReactNode } from "react";

import { ContactForm } from "@/components/marketing/contact-form";
import { WebchatLauncher } from "@/components/marketing/webchat-launcher";

// ============================================================
// Landing pública de Nexus BPO.
//
// Dirección: la mesa de cartera. Papel cálido, tinta, líneas de
// libro mayor y comprobantes reales (cartera, acuerdo firmado,
// agenda). Sin fotos de stock, sin métricas inventadas y sin
// tarjetas genéricas: cada bloque se lee como un documento de la
// operación. Los paneles son ejemplos y lo dicen.
//
// Los logos de canal viven en /public/logos y se sirven locales.
// ============================================================

const CHANNELS = [
  { name: "WhatsApp Business", src: "/logos/whatsapp.svg" },
  { name: "Instagram", src: "/logos/instagram.svg" },
  { name: "Messenger", src: "/logos/facebook.svg" },
  { name: "TikTok", src: "/logos/tiktok.svg" },
];

const QUICK_LINKS = [
  {
    title: "Solicitar una demo",
    description: "Conozca el flujo con su cartera",
    href: "#contacto",
  },
  {
    title: "Ver los módulos",
    description: "Cartera, acuerdos y agenda",
    href: "#servicios",
  },
  {
    title: "Acceder al CRM",
    description: "Equipos y administradores",
    href: "/login",
  },
  {
    title: "Estado del sistema",
    description: "Disponibilidad y servicios",
    href: "/estado-del-sistema",
  },
];

const MODULES = [
  {
    id: "cartera",
    title: "Cartera y priorización",
    description:
      "Importe saldos, vencimientos y responsables. La cola del día se ordena por urgencia, valor, propensión y contactabilidad.",
    points: ["Un gestor asignado por deudor", "Saldos en USD, sin conversión inventada"],
  },
  {
    id: "acuerdos",
    title: "Acuerdos de pago",
    description:
      "Promesas con monto, fecha y estado. El deudor acepta desde el portal y el texto del acuerdo queda congelado como evidencia.",
    points: ["Firma con nombre, fecha e IP", "Cumplida, parcial o pendiente"],
  },
  {
    id: "agenda",
    title: "Agenda de llamadas",
    description:
      "El deudor reserva un cupo de 30 minutos con su gestor, de lunes a sábado. El equipo cierra la cita con su resultado.",
    points: ["Sin choques de cupo por gestor", "Zona horaria del negocio"],
  },
  {
    id: "bandeja",
    title: "Bandeja omnicanal",
    description:
      "WhatsApp, Instagram, Messenger y TikTok en una sola cola, cruzados con su deudor.",
  },
  {
    id: "conciliacion",
    title: "Pagos y conciliación",
    description:
      "Pagos en USD o Bs con tasa, fecha y origen. Sin tasa, no hay conversión.",
  },
  {
    id: "portal",
    title: "Portal del deudor",
    description:
      "Enlace con token: solo su saldo, sus acuerdos y sus citas. Nada de terceros.",
  },
  {
    id: "analitica",
    title: "Analítica de cobranza",
    description:
      "Recuperación, promesas y contacto efectivo por espacio activo.",
  },
  {
    id: "controles",
    title: "Controles y cierre",
    description:
      "Cierre diario de solo lectura y correcciones de dinero con motivo.",
  },
];

const STEPS = [
  {
    title: "Cargue su cartera",
    description:
      "Saldos, vencimientos y gestores. La moneda base es USD y cada deudor queda con un responsable.",
  },
  {
    title: "Priorice el día",
    description:
      "La cola se ordena por urgencia, valor y contactabilidad. El gestor sabe por dónde empezar.",
  },
  {
    title: "Gestione y acuerde",
    description:
      "Conversación omnicanal, promesa con monto y fecha, y firma del deudor en su portal.",
  },
  {
    title: "Concilie y cierre",
    description:
      "Pago con tasa registrada, cierre de solo lectura y ajustes con motivo auditado.",
  },
];

const CONTROLS = [
  {
    title: "Aislamiento por espacio",
    description:
      "Cada tabla tiene RLS. Una consulta sin la política del espacio devuelve cero filas, incluso contra la API.",
  },
  {
    title: "Portal sin datos sensibles",
    description:
      "El token identifica al deudor. Las funciones del portal no aceptan un identificador ajeno ni exponen documentos o teléfonos.",
  },
  {
    title: "Correcciones trazables",
    description:
      "Cambiar o anular un pago exige motivo y permisos de administrador. El antes y el después quedan en el historial.",
  },
  {
    title: "Cierre diario inmutable",
    description:
      "El corte es de solo lectura. Recalcular la prioridad es una acción manual y explícita, no un efecto invisible.",
  },
];

const CARTERA = [
  {
    name: "Comercial Andina C.A.",
    state: "Vencido · 45 días",
    amount: "USD 4.820,00",
    tone: "bg-brand-oxide",
  },
  {
    name: "María Rondón",
    state: "Promesa · hoy",
    amount: "USD 310,00",
    tone: "bg-brand-teal-deep",
  },
  {
    name: "Inversiones Delta",
    state: "Abono parcial",
    amount: "USD 2.150,00",
    tone: "bg-brand-ink/30",
  },
];

const AGENDA_DAYS = ["Lun 08", "Mar 09", "Mié 10"];

const AGENDA_ROWS: { time: string; cells: (string | null)[] }[] = [
  { time: "09:00", cells: [null, "Comercial Andina", null] },
  { time: "09:30", cells: [null, null, null] },
  { time: "10:00", cells: [null, null, null] },
  { time: "10:30", cells: ["María Rondón", null, "J. Pérez"] },
  { time: "11:00", cells: [null, null, null] },
];

function Arrow({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      className={className}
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
  );
}

function Check({ className = "" }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      className={`h-3.5 w-3.5 shrink-0 ${className}`}
      fill="none"
      stroke="currentColor"
      viewBox="0 0 16 16"
    >
      <path
        d="m2.5 8.5 3.5 3.5 7.5-8"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.6"
      />
    </svg>
  );
}

function SectionHeading({
  title,
  note,
}: {
  title: string;
  note?: string;
}) {
  return (
    <div className="flex flex-col gap-4 border-t border-brand-ink/20 pt-6 sm:flex-row sm:items-end sm:justify-between">
      <h2 className="max-w-2xl font-editorial text-[clamp(1.9rem,3.2vw,2.65rem)] font-medium leading-[1.04] tracking-[-0.015em] text-brand-ink">
        {title}
      </h2>
      {note ? (
        <p className="max-w-[19rem] font-mono text-[10px] uppercase leading-relaxed tracking-[0.08em] text-brand-ink/65">
          {note}
        </p>
      ) : null}
    </div>
  );
}

export function Landing() {
  return (
    <div className="landing min-h-screen bg-brand-paper text-brand-ink">
      <a
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-[60] focus:bg-brand-ink focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-brand-paper"
        href="#contenido"
      >
        Ir al contenido
      </a>

      {/* ---------------- Franja de contacto ---------------- */}
      <div className="border-b border-brand-ink/15">
        <div className="mx-auto flex max-w-[1240px] items-center justify-between gap-4 px-5 py-2 font-mono text-[10px] uppercase tracking-[0.09em] sm:px-8">
          <div className="flex items-center gap-6">
            <a
              className="tracking-[0.03em] text-brand-ink/70 transition-colors hover:text-brand-teal-deep"
              href="tel:+584222433946"
            >
              +58 422 2433946
            </a>
            <a
              className="hidden normal-case tracking-[0.02em] text-brand-ink/70 transition-colors hover:text-brand-teal-deep sm:inline"
              href="mailto:contacto@nexusbpo.space"
            >
              contacto@nexusbpo.space
            </a>
          </div>
          <div className="flex items-center gap-6">
            <span className="hidden text-brand-ink/65 md:inline">
              Lun a sáb · 9:00 a 18:00 · UTC−4
            </span>
            <a
              className="border-b border-brand-ink/30 pb-0.5 font-semibold text-brand-ink transition-colors hover:border-brand-teal-deep hover:text-brand-teal-deep"
              href="/login"
            >
              Acceso clientes
            </a>
          </div>
        </div>
      </div>

      {/* ---------------- Cabecera ---------------- */}
      <header className="sticky top-0 z-40 border-b border-brand-ink/15 bg-brand-paper">
        <div className="mx-auto flex max-w-[1240px] items-center justify-between gap-6 px-5 py-3.5 sm:px-8">
          <Link className="flex items-center gap-3" href="/">
            <Image
              alt=""
              className="h-10 w-10 shrink-0 object-contain mix-blend-multiply"
              height={40}
              priority
              src="/brand/nexus-bpo-symbol.png"
              width={40}
            />
            <span className="leading-none">
              <span className="block font-editorial text-[25px] font-medium leading-none tracking-[-0.01em] text-brand-ink">
                Nexus
              </span>
              <span className="mt-1 block font-mono text-[8px] uppercase tracking-[0.36em] text-brand-ink/65">
                BPO
              </span>
            </span>
          </Link>

          <nav
            aria-label="Navegación principal"
            className="hidden items-center gap-7 text-[12px] font-medium text-brand-ink/65 lg:flex"
          >
            <a
              className="border-b border-brand-teal-deep pb-1 text-brand-ink"
              href="#inicio"
            >
              Inicio
            </a>
            <a
              className="border-b border-transparent pb-1 transition-colors hover:border-brand-ink/30 hover:text-brand-ink"
              href="#servicios"
            >
              Servicios
            </a>
            <a
              className="border-b border-transparent pb-1 transition-colors hover:border-brand-ink/30 hover:text-brand-ink"
              href="#como-funciona"
            >
              Cómo funciona
            </a>
            <a
              className="border-b border-transparent pb-1 transition-colors hover:border-brand-ink/30 hover:text-brand-ink"
              href="#seguridad"
            >
              Seguridad
            </a>
            <a
              className="border-b border-transparent pb-1 transition-colors hover:border-brand-ink/30 hover:text-brand-ink"
              href="#contacto"
            >
              Contacto
            </a>
          </nav>

          <div className="flex items-center gap-3">
            <a
              className="hidden bg-brand-ink px-5 py-3 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-brand-paper transition-colors hover:bg-brand-teal-deep sm:inline-flex"
              href="#contacto"
            >
              Solicitar demo
            </a>

            <details className="group relative lg:hidden">
              <summary className="flex cursor-pointer list-none items-center gap-2 border border-brand-ink/25 px-3 py-2 font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-brand-ink">
                Menú
                <svg
                  aria-hidden="true"
                  className="h-3 w-3 transition-transform group-open:rotate-180"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path
                    d="m6 9 6 6 6-6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth="1.5"
                  />
                </svg>
              </summary>
              <div className="absolute right-0 top-full z-50 mt-2 w-72 border border-brand-ink/20 bg-brand-paper p-1.5 shadow-[0_18px_30px_-20px_rgba(18,38,61,0.5)]">
                {[
                  { label: "Inicio", href: "#inicio" },
                  { label: "Servicios", href: "#servicios" },
                  { label: "Cómo funciona", href: "#como-funciona" },
                  { label: "Seguridad", href: "#seguridad" },
                  { label: "Contacto", href: "#contacto" },
                ].map((item) => (
                  <a
                    className="block px-3 py-2.5 text-sm font-medium text-brand-ink/75 hover:bg-brand-paper-deep"
                    href={item.href}
                    key={item.label}
                  >
                    {item.label}
                  </a>
                ))}
                <a
                  className="mt-1 block bg-brand-ink px-3 py-3 text-center font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-brand-paper"
                  href="#contacto"
                >
                  Solicitar demo
                </a>
              </div>
            </details>
          </div>
        </div>
      </header>

      <main id="contenido">
        {/* ---------------- Portada ---------------- */}
        <section className="border-b border-brand-ink/15" id="inicio">
          <div className="mx-auto grid max-w-[1240px] gap-14 px-5 pb-16 pt-14 sm:px-8 lg:grid-cols-12 lg:gap-10 lg:pb-20 lg:pt-20">
            <div className="lg:col-span-7 lg:pr-8">
              <h1 className="font-editorial text-[clamp(2.9rem,6vw,4.9rem)] font-medium leading-[0.94] tracking-[-0.03em] text-brand-ink">
                Cobranza ordenada.
                <span className="mt-1 block italic text-brand-teal-deep">
                  Cartera bajo control.
                </span>
              </h1>

              <p className="mt-8 max-w-[54ch] text-[17px] leading-[1.7] text-brand-ink/70">
                Nexus reúne cartera, conversaciones, acuerdos de pago y agenda de
                llamadas en una sola operación. Su equipo ve qué cobrar primero,
                qué se prometió y qué se pagó, sin planillas paralelas.
              </p>

              <div className="mt-9 flex flex-col gap-4 sm:flex-row sm:items-center sm:gap-7">
                <a
                  className="group inline-flex items-center justify-between gap-6 bg-brand-ink px-6 py-3.5 text-sm font-semibold text-brand-paper transition-colors hover:bg-brand-teal-deep"
                  href="#contacto"
                >
                  Solicitar una demostración
                  <Arrow className="h-4 w-4 transition-transform group-hover:translate-x-1" />
                </a>
                <a
                  className="inline-flex items-center gap-2 self-start border-b border-brand-ink/40 pb-1 text-sm font-semibold text-brand-ink transition-colors hover:border-brand-teal-deep hover:text-brand-teal-deep"
                  href="#servicios"
                >
                  Conocer los módulos
                  <Arrow className="h-3.5 w-3.5" />
                </a>
              </div>

              <p className="mt-5 font-mono text-[10px] uppercase tracking-[0.1em] text-brand-ink/65">
                Dos años en el mercado venezolano · Desde 2024
              </p>

              <div className="mt-11 border-t border-brand-ink/15 pt-4">
                <p className="font-mono text-[9px] uppercase tracking-[0.12em] text-brand-ink/65">
                  Dentro de la operación
                </p>
                <ul className="mt-3 grid max-w-2xl grid-cols-1 gap-x-8 gap-y-2 text-[13px] text-brand-ink/75 sm:grid-cols-2">
                  {[
                    "Portal del deudor con enlace seguro",
                    "Acuerdos firmados con evidencia",
                    "Pagos con tasa registrada",
                    "Cierre diario y trazabilidad",
                  ].map((item) => (
                    <li className="flex items-start gap-2.5" key={item}>
                      <span
                        aria-hidden="true"
                        className="mt-2 h-1.5 w-1.5 shrink-0 bg-brand-teal-deep"
                      />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>

            {/* Cartera del día + acuerdo firmado */}
            <div className="lg:col-span-5 lg:border-l lg:border-brand-ink/15 lg:pl-10">
              <div className="relative mx-auto w-full max-w-[430px] lg:mt-2">
                <div className="border border-brand-ink/25 bg-brand-sheet">
                  <div className="flex items-center justify-between bg-brand-ink px-4 py-2.5">
                    <span className="font-mono text-[9px] font-semibold uppercase tracking-[0.16em] text-brand-paper">
                      Cartera del día
                    </span>
                    <span className="font-mono text-[9px] uppercase tracking-[0.12em] text-brand-paper/60">
                      Ejemplo
                    </span>
                  </div>

                  <table className="w-full border-collapse text-left">
                    <thead>
                      <tr className="border-b border-brand-ink/15">
                        <th className="px-4 py-2 font-mono text-[8px] font-normal uppercase tracking-[0.1em] text-brand-ink/65">
                          Deudor
                        </th>
                        <th className="px-2 py-2 font-mono text-[8px] font-normal uppercase tracking-[0.1em] text-brand-ink/65">
                          Estado
                        </th>
                        <th className="px-4 py-2 text-right font-mono text-[8px] font-normal uppercase tracking-[0.1em] text-brand-ink/65">
                          Saldo
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {CARTERA.map((row) => (
                        <tr
                          className="border-b border-brand-ink/10 last:border-0"
                          key={row.name}
                        >
                          <td className="px-4 py-3 text-[11px] font-semibold leading-tight">
                            {row.name}
                          </td>
                          <td className="px-2 py-3">
                            <span className="flex items-center gap-1.5 font-mono text-[8px] uppercase tracking-[0.04em] text-brand-ink/65">
                              <span
                                aria-hidden="true"
                                className={`h-1.5 w-1.5 shrink-0 ${row.tone}`}
                              />
                              {row.state}
                            </span>
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 text-right font-mono text-[10px] tabular-nums">
                            {row.amount}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>

                  <div className="flex items-end justify-between border-t border-brand-ink/25 px-4 py-3">
                    <span className="font-mono text-[8px] uppercase tracking-[0.1em] text-brand-ink/65">
                      Total exigible
                    </span>
                    <div className="text-right">
                      <p className="font-mono text-[12px] font-semibold tabular-nums">
                        USD 184.320,00
                      </p>
                      <p className="font-mono text-[8px] uppercase tracking-[0.06em] text-brand-ink/60">
                        12 gestiones hoy
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center justify-between border-t border-brand-ink/15 bg-brand-paper px-4 py-2 font-mono text-[8px] uppercase tracking-[0.08em] text-brand-ink/60">
                    <span>Ejemplo de operación</span>
                    <span>Actualizado 09:00</span>
                  </div>
                </div>

                <div className="relative z-10 ml-5 mt-5 rotate-[-1.4deg] border border-brand-ink/25 bg-brand-sheet px-4 py-4 shadow-[0_18px_28px_-22px_rgba(18,38,61,0.55)] sm:ml-8">
                  <div className="flex items-start justify-between gap-4">
                    <p className="font-mono text-[8px] uppercase tracking-[0.12em] text-brand-ink/65">
                      Acuerdo de pago · PTP-2481
                    </p>
                    <span className="landing-stamp absolute right-4 top-2 border-2 border-brand-teal-deep/80 px-2.5 py-1 font-mono text-[9px] font-semibold uppercase tracking-[0.18em] text-brand-teal-deep">
                      Firmado
                    </span>
                  </div>
                  <p className="mt-2 font-editorial text-[21px] italic leading-none">
                    María Rondón
                  </p>
                  <p className="mt-1.5 font-mono text-[10px] tabular-nums text-brand-ink/70">
                    USD 310,00 · compromiso 12 dic 2026
                  </p>
                  <div className="mt-3 flex items-center justify-between gap-3 border-t border-dashed border-brand-ink/25 pt-2">
                    <span className="font-mono text-[8px] uppercase tracking-[0.1em] text-brand-ink/65">
                      Firma del deudor
                    </span>
                    <span className="font-mono text-[8px] tabular-nums text-brand-ink/65">
                      10:42 · IP registrada
                    </span>
                  </div>
                </div>

                <p className="mt-7 text-right font-mono text-[8px] uppercase tracking-[0.1em] text-brand-ink/60">
                  Cifras en USD · sin conversión sin tasa registrada
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* ---------------- Accesos rápidos ---------------- */}
        <section aria-label="Accesos rápidos" className="border-b border-brand-ink/15">
          <div className="mx-auto grid max-w-[1240px] px-5 sm:grid-cols-2 sm:px-8 lg:grid-cols-4">
            {QUICK_LINKS.map((link) => {
              const content = (
                <>
                  <span>
                    <span className="block text-[12px] font-semibold">
                      {link.title}
                    </span>
                    <span className="mt-0.5 block text-[11px] text-brand-ink/65">
                      {link.description}
                    </span>
                  </span>
                  <Arrow className="h-4 w-4 shrink-0 text-brand-ink/25 transition-all group-hover:translate-x-0.5 group-hover:text-brand-teal-deep" />
                </>
              );
              const className =
                "group flex items-center justify-between gap-5 border-b border-brand-ink/10 py-4 transition-colors hover:bg-brand-paper-deep/50 sm:first:border-b-0 sm:border-b-0 lg:border-l lg:border-b-0 lg:px-6 lg:first:border-l-0 lg:first:pl-0 lg:last:pr-0";

              return link.href.startsWith("#") ? (
                <a className={className} href={link.href} key={link.title}>
                  {content}
                </a>
              ) : (
                <Link className={className} href={link.href} key={link.title}>
                  {content}
                </Link>
              );
            })}
          </div>
        </section>

        {/* ---------------- Canales ---------------- */}
        <section className="border-b border-brand-ink/15">
          <div className="mx-auto flex max-w-[1240px] flex-col gap-5 px-5 py-6 sm:px-8 lg:flex-row lg:items-center lg:justify-between">
            <p className="font-mono text-[9px] uppercase tracking-[0.12em] text-brand-ink/65">
              Canales · una sola bandeja
            </p>

            <ul className="flex flex-wrap items-center gap-x-7 gap-y-3">
              {CHANNELS.map((channel) => (
                <li className="flex items-center gap-2" key={channel.name}>
                  <Image
                    alt=""
                    className="h-5 w-5"
                    height={20}
                    src={channel.src}
                    unoptimized
                    width={20}
                  />
                  <span className="text-[12px] font-medium text-brand-ink/75">
                    {channel.name}
                  </span>
                </li>
              ))}
            </ul>

            <p className="font-mono text-[9px] uppercase tracking-[0.1em] text-brand-ink/65">
              USD base · Bs con tasa registrada
            </p>
          </div>
        </section>

        {/* ---------------- Módulos ---------------- */}
        <section
          className="scroll-mt-20 border-b border-brand-ink/15 py-16 lg:py-20"
          id="servicios"
        >
          <div className="mx-auto max-w-[1240px] px-5 sm:px-8">
            <SectionHeading
              note="Ocho módulos sobre el mismo registro de deudor. Cada uno reemplaza una planilla o un archivo aparte."
              title="Una operación de cobranza completa"
            />

            <div className="mt-9 border-t border-brand-ink/20">
              {MODULES.map((module) => (
                <a
                  className="group -mx-3 grid scroll-mt-24 grid-cols-1 gap-1 border-b border-brand-ink/15 px-3 py-5 transition-colors hover:bg-brand-paper-deep/60 lg:grid-cols-12 lg:items-baseline lg:gap-6"
                  href="#contacto"
                  id={module.id}
                  key={module.id}
                >
                  <h3 className="text-[15px] font-semibold tracking-[-0.01em] lg:col-span-4">
                    {module.title}
                  </h3>
                  <div className="lg:col-span-7">
                    <p className="max-w-[62ch] text-[13px] leading-relaxed text-brand-ink/65">
                      {module.description}
                    </p>
                    {module.points ? (
                      <p className="mt-1.5 font-mono text-[9px] uppercase leading-relaxed tracking-[0.05em] text-brand-teal-deep/90">
                        {module.points.join(" · ")}
                      </p>
                    ) : null}
                  </div>
                  <span className="hidden justify-self-end text-brand-ink/25 transition-colors group-hover:text-brand-teal-deep lg:col-span-1 lg:block">
                    <Arrow className="h-4 w-4" />
                  </span>
                </a>
              ))}
            </div>
          </div>
        </section>

        {/* ---------------- Método ---------------- */}
        <section
          className="scroll-mt-20 border-b border-brand-ink/15 bg-brand-paper-deep py-16 lg:py-20"
          id="como-funciona"
        >
          <div className="mx-auto max-w-[1240px] px-5 sm:px-8">
            <SectionHeading
              note="Cuatro pasos con un responsable claro en cada uno. Sin estados inventados ni cifras que nadie puede sostener."
              title="Del archivo de cartera al cierre del día"
            />

            <ol className="mt-9 grid gap-px border border-brand-ink/15 bg-brand-ink/15 sm:grid-cols-2 lg:grid-cols-4">
              {STEPS.map((step, index) => (
                <li
                  className="bg-brand-paper-deep px-5 pb-7 pt-5"
                  key={step.title}
                >
                  <p className="font-editorial text-[32px] leading-none text-brand-ink/60">
                    {String(index + 1).padStart(2, "0")}
                  </p>
                  <h3 className="mt-5 text-[13px] font-semibold leading-snug">
                    {step.title}
                  </h3>
                  <p className="mt-2 text-[12px] leading-relaxed text-brand-ink/70">
                    {step.description}
                  </p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* ---------------- Acuerdos ---------------- */}
        <section className="border-b border-brand-ink/15 py-16 lg:py-20">
          <div className="mx-auto grid max-w-[1240px] gap-12 px-5 sm:px-8 lg:grid-cols-12 lg:items-center lg:gap-14">
            <div className="lg:col-span-6">
              <h2 className="max-w-[19ch] font-editorial text-[clamp(1.9rem,3.2vw,2.65rem)] font-medium leading-[1.04] tracking-[-0.015em]">
                Una promesa de pago no es un mensaje: es un registro firmado
              </h2>
              <p className="mt-6 max-w-[54ch] text-[15px] leading-[1.7] text-brand-ink/70">
                El gestor registra monto y fecha. El deudor la acepta en su portal
                con nombre, fecha e IP, y el texto del acuerdo queda congelado. Si
                después hay que renegociar, se crea un acuerdo nuevo con su propio
                registro.
              </p>

              <ul className="mt-8 space-y-2.5 border-t border-brand-ink/15 pt-5 text-[13px] text-brand-ink/75">
                {[
                  "Solo se firman promesas abiertas de hoy en adelante.",
                  "La firma es idempotente: repetirla no duplica el comprobante.",
                  "El equipo ve la evidencia en la ficha del deudor.",
                  "El comprobante conserva el texto aceptado.",
                ].map((item) => (
                  <li className="flex items-start gap-2.5" key={item}>
                    <Check className="mt-0.5 text-brand-teal-deep" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>

              <a
                className="group mt-8 inline-flex items-center gap-2 border-b border-brand-ink/40 pb-1 text-[12px] font-semibold text-brand-ink transition-colors hover:border-brand-teal-deep hover:text-brand-teal-deep"
                href="#contacto"
              >
                Ver el flujo con su cartera
                <Arrow className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
              </a>
            </div>

            <div className="lg:col-span-6">
              <div className="border border-brand-ink/25 bg-brand-sheet">
                <div className="flex items-start justify-between gap-4 border-b-2 border-brand-ink/40 px-6 py-4">
                  <div>
                    <p className="font-mono text-[8px] uppercase tracking-[0.14em] text-brand-ink/65">
                      Comprobante de acuerdo
                    </p>
                    <p className="mt-1 font-editorial text-[22px] leading-none">
                      PTP-2481
                    </p>
                  </div>
                  <span className="inline-flex items-center gap-1.5 border border-brand-teal-deep/50 px-2 py-1 font-mono text-[8px] font-semibold uppercase tracking-[0.12em] text-brand-teal-deep">
                    <Check />
                    Firmado
                  </span>
                </div>

                <dl className="px-6 py-1 text-[13px]">
                  <AgreementRow label="Deudor" value="María Rondón" />
                  <AgreementRow label="Monto" value="USD 310,00" strong />
                  <AgreementRow
                    label="Compromiso"
                    value="12 de diciembre de 2026"
                  />
                  <AgreementRow label="Canal" value="WhatsApp Business" />
                </dl>

                <div className="mx-6 mb-4 mt-3 border border-brand-ink/15 bg-brand-paper p-4">
                  <p className="font-mono text-[8px] uppercase tracking-[0.12em] text-brand-ink/65">
                    Aceptación del deudor
                  </p>
                  <p className="mt-2 font-editorial text-[22px] italic leading-none text-brand-ink">
                    María Rondón
                  </p>
                  <p className="mt-1 font-mono text-[9px] tabular-nums text-brand-ink/65">
                    08/12/2026 · 10:42 · IP registrada
                  </p>
                  <p className="mt-3 border-t border-dashed border-brand-ink/20 pt-2 text-[10px] leading-relaxed text-brand-ink/65">
                    Texto del acuerdo congelado al momento de la firma.
                  </p>
                </div>

                <p className="border-t border-brand-ink/15 px-6 py-3 font-mono text-[8px] uppercase tracking-[0.1em] text-brand-ink/60">
                  Ejemplo de operación
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* ---------------- Agenda ---------------- */}
        <section className="border-b border-brand-ink/15 pb-16 lg:pb-20">
          <div className="mx-auto grid max-w-[1240px] gap-12 px-5 sm:px-8 lg:grid-cols-12 lg:items-center lg:gap-14">
            <div className="order-2 lg:order-1 lg:col-span-6">
              <div className="border border-brand-ink/25 bg-brand-sheet">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-brand-ink/20 px-4 py-3">
                  <div>
                    <p className="font-mono text-[8px] uppercase tracking-[0.12em] text-brand-ink/65">
                      Agenda del equipo
                    </p>
                    <p className="mt-1 text-[12px] font-semibold">
                      Semana del 8 de diciembre
                    </p>
                  </div>
                  <div className="flex border border-brand-ink/20 font-mono text-[8px] uppercase tracking-[0.06em]">
                    <span className="bg-brand-ink px-2 py-1 text-brand-paper">
                      Mis llamadas
                    </span>
                    <span className="px-2 py-1 text-brand-ink/65">Todas</span>
                  </div>
                </div>

                <table className="w-full table-fixed border-collapse">
                  <thead>
                    <tr>
                      <th className="w-11 border-b border-brand-ink/20 px-2 py-2 text-left font-mono text-[8px] font-normal uppercase tracking-[0.06em] text-brand-ink/60">
                        Hora
                      </th>
                      {AGENDA_DAYS.map((day) => (
                        <th
                          className="border-b border-l border-brand-ink/20 px-2 py-2 text-left font-mono text-[8px] font-normal uppercase tracking-[0.06em] text-brand-ink/60"
                          key={day}
                        >
                          {day}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {AGENDA_ROWS.map((row) => (
                      <tr key={row.time}>
                        <td className="border-b border-brand-ink/10 px-2 py-2 font-mono text-[9px] tabular-nums text-brand-ink/60">
                          {row.time}
                        </td>
                        {row.cells.map((cell, index) => (
                          <td
                            className={`border-b border-l border-brand-ink/10 px-2 py-2 align-middle ${
                              cell
                                ? "bg-[#dcefe9]"
                                : "text-brand-ink/65"
                            }`}
                            key={`${row.time}-${AGENDA_DAYS[index]}`}
                          >
                            {cell ? (
                              <span className="block truncate text-[9px] font-semibold leading-tight text-brand-ink">
                                {cell}
                              </span>
                            ) : (
                              <span className="font-mono text-[8px] uppercase tracking-[0.06em]">
                                Libre
                              </span>
                            )}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>

                <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 font-mono text-[8px] uppercase tracking-[0.08em] text-brand-ink/60">
                  <span>Cupos de 30 min · lun a sáb</span>
                  <span>Ejemplo de operación</span>
                </div>
              </div>
            </div>

            <div className="order-1 lg:order-2 lg:col-span-6">
              <h2 className="max-w-[18ch] font-editorial text-[clamp(1.9rem,3.2vw,2.65rem)] font-medium leading-[1.04] tracking-[-0.015em]">
                El deudor reserva. El gestor llega con el contexto.
              </h2>
              <p className="mt-6 max-w-[52ch] text-[15px] leading-[1.7] text-brand-ink/70">
                El portal ofrece cupos reales del gestor asignado, con la zona
                horaria del negocio. No hay ida y vuelta de mensajes para cuadrar
                una hora, y cada cita queda con su resultado.
              </p>

              <ul className="mt-8 space-y-2.5 border-t border-brand-ink/15 pt-5 text-[13px] text-brand-ink/75">
                {[
                  "Cupos de 30 minutos, de lunes a sábado.",
                  "Mínimo dos horas de anticipación para reservar.",
                  "Una cita abierta por deudor y un cupo por gestor.",
                  "El gestor la cierra como cumplida, no asistió o cancelada.",
                ].map((item) => (
                  <li className="flex items-start gap-2.5" key={item}>
                    <Check className="mt-0.5 text-brand-teal-deep" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>

        {/* ---------------- Analítica y controles ---------------- */}
        <section
          className="scroll-mt-20 bg-brand-ink py-16 text-brand-paper lg:py-20"
          id="seguridad"
        >
          <div className="mx-auto grid max-w-[1240px] gap-12 px-5 sm:px-8 lg:grid-cols-12 lg:items-start lg:gap-16">
            <div className="lg:col-span-5">
              <h2 className="max-w-[14ch] font-editorial text-[clamp(1.9rem,3.2vw,2.65rem)] font-medium leading-[1.04] tracking-[-0.015em]">
                Números que salen de su operación
              </h2>
              <p className="mt-6 max-w-[44ch] text-[14px] leading-[1.7] text-brand-paper/70">
                Los reportes se filtran por el espacio activo. Si un bloque no
                puede calcularse, se nombra el error en vez de mostrar un cero
                engañoso.
              </p>
              <a
                className="group mt-7 inline-flex items-center gap-2 border-b border-[#7FD8CF]/60 pb-1 font-mono text-[10px] uppercase tracking-[0.1em] text-[#7FD8CF] transition-colors hover:border-brand-paper hover:text-brand-paper"
                href="#contacto"
              >
                Ver un reporte de ejemplo
                <Arrow className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
              </a>

              <p className="mt-10 font-mono text-[9px] uppercase leading-relaxed tracking-[0.1em] text-brand-paper/60">
                RLS por espacio
                <br />
                Token sin datos ajenos
                <br />
                Correcciones con motivo
                <br />
                Cierre de solo lectura
              </p>
            </div>

            <div className="lg:col-span-7">
              <div className="border-t border-brand-paper/15">
                {CONTROLS.map((control) => (
                  <div
                    className="border-b border-brand-paper/15 py-5"
                    key={control.title}
                  >
                    <h3 className="text-[13px] font-semibold">
                      {control.title}
                    </h3>
                    <p className="mt-1.5 max-w-[60ch] text-[12px] leading-relaxed text-brand-paper/65">
                      {control.description}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* ---------------- Cierre ---------------- */}
        <section className="border-b border-brand-ink/15 bg-brand-paper py-12 lg:py-16">
          <div className="mx-auto grid max-w-[1240px] items-center gap-8 px-5 sm:px-8 lg:grid-cols-12">
            <div className="lg:col-span-8">
              <h2 className="max-w-[22ch] font-editorial text-[clamp(1.8rem,3vw,2.45rem)] font-medium leading-[1.06] tracking-[-0.015em]">
                ¿Necesita ordenar su cobranza este trimestre?
              </h2>
              <p className="mt-3 max-w-[52ch] text-[14px] leading-relaxed text-brand-ink/65">
                Revisamos su cartera actual y le mostramos cómo quedaría la cola
                del día, los acuerdos y el cierre.
              </p>
            </div>
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center lg:col-span-4 lg:justify-end">
              <a
                className="inline-flex items-center justify-center bg-brand-ink px-6 py-3.5 text-sm font-semibold text-brand-paper transition-colors hover:bg-brand-teal-deep"
                href="#contacto"
              >
                Agendar demostración
              </a>
              <a
                className="inline-flex items-center gap-2 self-start border-b border-brand-ink/40 pb-1 text-[12px] font-semibold transition-colors hover:border-brand-teal-deep hover:text-brand-teal-deep"
                href="https://wa.me/584222433946"
                rel="noreferrer"
                target="_blank"
              >
                <Image
                  alt=""
                  className="h-4 w-4"
                  height={16}
                  src="/logos/whatsapp.svg"
                  unoptimized
                  width={16}
                />
                WhatsApp
              </a>
            </div>
          </div>
        </section>

        {/* ---------------- Contacto ---------------- */}
        <section
          className="scroll-mt-20 py-16 lg:py-20"
          id="contacto"
        >
          <div className="mx-auto grid max-w-[1240px] gap-12 px-5 sm:px-8 lg:grid-cols-12 lg:items-start lg:gap-14">
            <div className="lg:col-span-5">
              <h2 className="max-w-[13ch] font-editorial text-[clamp(1.9rem,3.2vw,2.65rem)] font-medium leading-[1.04] tracking-[-0.015em]">
                Cuéntenos cómo cobra hoy
              </h2>
              <p className="mt-6 max-w-[46ch] text-[14px] leading-[1.7] text-brand-ink/70">
                Déjenos sus datos. Coordinamos una demostración con su equipo y
                revisamos cartera, canales, acuerdos y reportes con casos reales de
                su operación.
              </p>

              <dl className="mt-8 border-t border-brand-ink/20 text-[13px]">
                <ContactRow label="Correo">
                  <a
                    className="border-b border-brand-ink/25 pb-0.5 font-medium transition-colors hover:border-brand-teal-deep hover:text-brand-teal-deep"
                    href="mailto:contacto@nexusbpo.space"
                  >
                    contacto@nexusbpo.space
                  </a>
                </ContactRow>
                <ContactRow label="Teléfono">
                  <a
                    className="border-b border-brand-ink/25 pb-0.5 font-medium transition-colors hover:border-brand-teal-deep hover:text-brand-teal-deep"
                    href="tel:+584222433946"
                  >
                    +58 422 2433946
                  </a>
                </ContactRow>
                <ContactRow label="Horario">
                  Lunes a sábado, 9:00 a 18:00 (America/Caracas)
                </ContactRow>
                <ContactRow label="Ubicación">Caracas, Venezuela</ContactRow>
              </dl>

              <div className="mt-7 border border-brand-ink/15 bg-brand-paper-deep px-5 py-4">
                <p className="text-[12px] font-semibold text-brand-ink">
                  ¿Ya es cliente y busca su acuerdo?
                </p>
                <p className="mt-1 text-[12px] leading-relaxed text-brand-ink/70">
                  El enlace seguro llega por WhatsApp al número registrado. Si no
                  lo encuentra, escriba a su gestor de cobranza.
                </p>
              </div>
            </div>

            <div className="lg:col-span-7">
              <ContactForm />
            </div>
          </div>
        </section>
      </main>

      {/* ---------------- Pie ---------------- */}
      <footer className="bg-brand-ink text-brand-paper">
        <div className="mx-auto max-w-[1240px] px-5 py-12 sm:px-8">
          <div className="grid gap-10 border-b border-brand-paper/15 pb-10 lg:grid-cols-12">
            <div className="lg:col-span-4">
              <div className="flex items-center gap-3">
                <Image
                  alt=""
                  className="h-12 w-12 object-contain"
                  height={48}
                  src="/brand/nexus-bpo-symbol.png"
                  width={48}
                />
                <span className="leading-none">
                  <span className="block font-editorial text-[25px] font-medium leading-none">
                    Nexus
                  </span>
                  <span className="mt-1 block font-mono text-[8px] uppercase tracking-[0.36em] text-brand-paper/60">
                    BPO
                  </span>
                </span>
              </div>
              <p className="mt-5 max-w-[32ch] text-[12px] leading-relaxed text-brand-paper/65">
                Firma venezolana con dos años acompañando operaciones de
                cobranza. Caracas, Venezuela.
              </p>
              <p className="mt-5 font-mono text-[9px] uppercase tracking-[0.1em] text-brand-paper/55">
                Desde 2024
              </p>
            </div>

            <div className="grid grid-cols-2 gap-8 sm:grid-cols-4 lg:col-span-8">
              <FooterColumn
                links={[
                  { label: "Cartera y priorización", href: "#cartera" },
                  { label: "Acuerdos de pago", href: "#acuerdos" },
                  { label: "Agenda de llamadas", href: "#agenda" },
                  { label: "Portal del deudor", href: "#portal" },
                ]}
                title="Producto"
              />
              <FooterColumn
                links={[
                  { label: "Bandeja omnicanal", href: "#bandeja" },
                  { label: "Pagos y conciliación", href: "#conciliacion" },
                  { label: "Analítica de cobranza", href: "#analitica" },
                  { label: "Controles y cierre", href: "#controles" },
                ]}
                title="Plataforma"
              />
              <FooterColumn
                links={[
                  { label: "Cómo funciona", href: "#como-funciona" },
                  { label: "Seguridad", href: "/seguridad" },
                  { label: "Estado del sistema", href: "/estado-del-sistema" },
                  { label: "Acceso clientes", href: "/login" },
                ]}
                title="Recursos"
              />
              <FooterColumn
                links={[
                  { label: "Términos de servicio", href: "/terminos" },
                  { label: "Política de privacidad", href: "/privacidad" },
                  { label: "Cumplimiento Meta & API", href: "/cumplimiento" },
                  { label: "Todas las políticas", href: "/politicas" },
                ]}
                title="Legal"
              />
            </div>
          </div>

          <div className="mt-7 flex flex-col gap-3 font-mono text-[9px] uppercase tracking-[0.08em] text-brand-paper/55 sm:flex-row sm:items-center sm:justify-between">
            <p>© 2026 Nexus BPO · Caracas, Venezuela</p>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
              <span>Cloud API oficial</span>
              <span>SSL 256-bit</span>
              <Link className="hover:text-brand-paper" href="/eliminacion-de-datos">
                Eliminación de datos
              </Link>
              <Link className="hover:text-brand-paper" href="/signup">
                Crear cuenta
              </Link>
            </div>
          </div>
        </div>
      </footer>

      <a
        aria-label="Escribir por WhatsApp"
        className="fixed bottom-5 right-5 z-50 flex h-12 w-12 items-center justify-center rounded-full border border-brand-ink/15 bg-brand-paper shadow-[0_14px_28px_-14px_rgba(18,38,61,0.6)] transition-transform hover:scale-105"
        href="https://wa.me/584222433946"
        rel="noreferrer"
        target="_blank"
      >
        <Image
          alt=""
          className="h-6 w-6"
          height={24}
          src="/logos/whatsapp.svg"
          unoptimized
          width={24}
        />
      </a>

      <WebchatLauncher />
    </div>
  );
}

function AgreementRow({
  label,
  value,
  strong = false,
}: {
  label: string;
  value: string;
  strong?: boolean;
}) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-brand-ink/10 py-2.5 last:border-0">
      <dt className="font-mono text-[9px] uppercase tracking-[0.08em] text-brand-ink/65">
        {label}
      </dt>
      <dd
        className={
          strong
            ? "font-mono text-[12px] font-semibold tabular-nums"
            : "text-[12px] font-medium"
        }
      >
        {value}
      </dd>
    </div>
  );
}

function ContactRow({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="flex items-baseline gap-5 border-b border-brand-ink/15 py-3.5 last:border-0">
      <dt className="w-20 shrink-0 font-mono text-[9px] uppercase tracking-[0.08em] text-brand-ink/65">
        {label}
      </dt>
      <dd className="text-brand-ink/75">{children}</dd>
    </div>
  );
}

function FooterColumn({
  title,
  links,
}: {
  title: string;
  links: { label: string; href: string }[];
}) {
  return (
    <div>
      <h3 className="font-mono text-[8px] uppercase tracking-[0.14em] text-brand-paper/55">
        {title}
      </h3>
      <ul className="mt-4 space-y-2.5 text-[12px] text-brand-paper/65">
        {links.map((link) =>
          link.href.startsWith("#") ? (
            <li key={link.label}>
              <a
                className="transition-colors hover:text-brand-paper"
                href={link.href}
              >
                {link.label}
              </a>
            </li>
          ) : (
            <li key={link.label}>
              <Link
                className="transition-colors hover:text-brand-paper"
                href={link.href}
              >
                {link.label}
              </Link>
            </li>
          ),
        )}
      </ul>
    </div>
  );
}
