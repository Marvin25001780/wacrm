import Image from "next/image";
import Link from "next/link";

import { ContactForm } from "@/components/marketing/contact-form";

// ============================================================
// Landing pública de Nexus BPO.
//
// Composición institucional de cobranza: azul marino, verde teal
// y superficies claras. Sin CDN, sin fotografías de stock y sin
// promesas que el producto no cumpla. Los paneles muestran
// operaciones de ejemplo, marcadas como tales.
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

const FEATURED_SERVICES = [
  {
    id: "cartera",
    index: "01",
    title: "Cartera y priorización",
    description:
      "Importe saldos, vencimientos y responsables. La cola del día se ordena por urgencia, valor, propensión y contactabilidad.",
    points: [
      "Un gestor asignado por deudor",
      "Saldos en USD, sin conversión inventada",
    ],
  },
  {
    id: "acuerdos",
    index: "02",
    title: "Acuerdos de pago",
    description:
      "Promesas con monto, fecha y estado. El deudor acepta desde el portal y el texto del acuerdo queda congelado como evidencia.",
    points: ["Firma con nombre, fecha e IP", "Cumplida, parcial o pendiente"],
  },
  {
    id: "agenda",
    index: "03",
    title: "Agenda de llamadas",
    description:
      "El deudor reserva un cupo de 30 minutos con su gestor, de lunes a sábado. El equipo cierra la cita con su resultado.",
    points: ["Sin choques de cupo por gestor", "Zona horaria del negocio"],
  },
];

const OTHER_SERVICES = [
  {
    id: "bandeja",
    index: "04",
    title: "Bandeja omnicanal",
    description:
      "WhatsApp, Instagram, Messenger y TikTok en una sola cola, cruzados con su deudor.",
  },
  {
    id: "conciliacion",
    index: "05",
    title: "Pagos y conciliación",
    description:
      "Pagos en USD o Bs con tasa, fecha y origen. Sin tasa, no hay conversión.",
  },
  {
    id: "portal",
    index: "06",
    title: "Portal del deudor",
    description:
      "Enlace con token: solo su saldo, sus acuerdos y sus citas. Nada de terceros.",
  },
  {
    id: "analitica",
    index: "07",
    title: "Analítica de cobranza",
    description:
      "Recuperación, promesas y contacto efectivo por espacio activo.",
  },
  {
    id: "controles",
    index: "08",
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

function Check({ className = "text-brand-teal" }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      className={`h-4 w-4 shrink-0 ${className}`}
      fill="none"
      stroke="currentColor"
      viewBox="0 0 24 24"
    >
      <path
        d="M5 13l4 4L19 7"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2.5"
      />
    </svg>
  );
}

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
        d="M5 12h14m-6-6 6 6-6 6"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
    </svg>
  );
}

function SectionHead({
  kicker,
  title,
  intro,
  tone = "light",
}: {
  kicker: string;
  title: string;
  intro?: string;
  tone?: "light" | "dark";
}) {
  return (
    <div className="mx-auto max-w-3xl text-center">
      <p
        className={`text-[11px] font-semibold uppercase tracking-[0.22em] ${
          tone === "dark" ? "text-[#7FD8CF]" : "text-brand-teal"
        }`}
      >
        {kicker}
      </p>
      <h2
        className={`mt-4 text-2xl font-semibold uppercase leading-tight tracking-tight sm:text-[2.15rem] ${
          tone === "dark" ? "text-white" : "text-brand-navy"
        }`}
      >
        {title}
      </h2>
      {intro ? (
        <p
          className={`mx-auto mt-5 max-w-2xl text-sm leading-relaxed sm:text-base ${
            tone === "dark" ? "text-white/65" : "text-slate-600"
          }`}
        >
          {intro}
        </p>
      ) : null}
    </div>
  );
}

export function Landing() {
  return (
    <div className="min-h-screen bg-white text-slate-900">
      <a
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-[60] focus:bg-brand-navy focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-white"
        href="#contenido"
      >
        Ir al contenido
      </a>

      {/* ---------------- Barra superior ---------------- */}
      <div className="bg-[#081D36] text-white">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 py-2 text-[11px] sm:px-6 lg:px-8">
          <div className="flex items-center gap-5">
            <a
              className="font-medium text-white/75 transition-colors hover:text-white"
              href="tel:+584222433946"
            >
              +58 422 2433946
            </a>
            <a
              className="hidden font-medium text-white/75 transition-colors hover:text-white sm:inline"
              href="mailto:contacto@nexusbpo.space"
            >
              contacto@nexusbpo.space
            </a>
          </div>
          <div className="flex items-center gap-5">
            <span className="hidden text-white/45 md:inline">
              Lun a sáb · 9:00 a 18:00 (Caracas)
            </span>
            <a
              className="font-semibold text-white transition-colors hover:text-white/75"
              href="/login"
            >
              Acceso clientes
            </a>
          </div>
        </div>
      </div>

      {/* ---------------- Cabecera ---------------- */}
      <header className="sticky top-0 z-40 bg-brand-navy">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-6 px-4 py-4 sm:px-6 lg:px-8">
          <Link className="flex items-center gap-3" href="/">
            <Image
              alt=""
              className="h-12 w-12 shrink-0 object-contain"
              height={48}
              priority
              src="/brand/nexus-bpo-symbol.png"
              width={48}
            />
            <span className="leading-none">
              <span className="block text-lg font-semibold uppercase tracking-[0.12em] text-white">
                Nexus
              </span>
              <span className="mt-1 block text-[9px] font-medium uppercase tracking-[0.2em] text-white/50">
                BPO
              </span>
            </span>
          </Link>

          <nav
            aria-label="Navegación principal"
            className="hidden items-center gap-8 text-[13px] font-medium text-white/80 lg:flex"
          >
            <a className="text-white" href="#inicio">
              Inicio
            </a>
            <a className="transition-colors hover:text-white" href="#servicios">
              Servicios
            </a>
            <a
              className="transition-colors hover:text-white"
              href="#como-funciona"
            >
              Cómo funciona
            </a>
            <a className="transition-colors hover:text-white" href="#seguridad">
              Seguridad
            </a>
            <a className="transition-colors hover:text-white" href="#contacto">
              Contacto
            </a>
          </nav>

          <div className="flex items-center gap-3">
            <a
              className="hidden rounded-full bg-brand-teal px-5 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#00796E] sm:inline-flex"
              href="#contacto"
            >
              Solicitar demo
            </a>

            <details className="group relative lg:hidden">
              <summary className="flex cursor-pointer list-none items-center gap-2 border border-white/25 px-3 py-2 text-xs font-semibold text-white">
                Menú
                <svg
                  aria-hidden="true"
                  className="h-3.5 w-3.5 transition-transform group-open:rotate-180"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path
                    d="m6 9 6 6 6-6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth="2"
                  />
                </svg>
              </summary>
              <div className="absolute right-0 top-full z-50 mt-2 w-72 border border-slate-200 bg-white p-2 shadow-xl shadow-slate-900/10">
                {[
                  { label: "Inicio", href: "#inicio" },
                  { label: "Servicios", href: "#servicios" },
                  { label: "Cómo funciona", href: "#como-funciona" },
                  { label: "Seguridad", href: "#seguridad" },
                  { label: "Contacto", href: "#contacto" },
                ].map((item) => (
                  <a
                    className="block px-3 py-2 text-sm font-medium text-slate-700 hover:bg-brand-mist"
                    href={item.href}
                    key={item.label}
                  >
                    {item.label}
                  </a>
                ))}
                <a
                  className="mt-1 block bg-brand-teal px-3 py-2 text-center text-sm font-semibold text-white"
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
        {/* ---------------- Hero ---------------- */}
        <section className="relative bg-white" id="inicio">
          <div className="mx-auto grid max-w-7xl items-center gap-14 px-4 pb-24 pt-16 sm:px-6 lg:grid-cols-2 lg:gap-16 lg:pb-28 lg:pt-24 lg:px-8">
            <div>
              <p className="flex items-center gap-3 text-[11px] font-semibold uppercase tracking-[0.2em] text-slate-500">
                <span className="h-px w-8 bg-brand-teal" />
                Gestión de cobranza para empresas y BPOs
              </p>

              <h1 className="mt-6 text-4xl font-semibold uppercase leading-[1.06] tracking-[-0.01em] text-brand-navy sm:text-5xl lg:text-[3.4rem]">
                <span className="block">Cobranza</span>
                <span className="block">ordenada.</span>
              </h1>

              <p className="mt-4 text-base font-semibold uppercase tracking-[0.06em] text-brand-teal sm:text-lg">
                Cartera bajo control.
              </p>

              <p className="mt-5 max-w-xl text-base leading-relaxed text-slate-600 sm:text-lg">
                Nexus reúne cartera, conversaciones, acuerdos de pago y agenda de
                llamadas en una sola operación. Su equipo ve qué cobrar primero,
                qué se prometió y qué se pagó, sin planillas paralelas.
              </p>

              <div className="mt-8 flex flex-col gap-3 sm:flex-row">
                <a
                  className="inline-flex items-center justify-center gap-2 rounded-full bg-brand-teal px-7 py-3.5 text-sm font-semibold text-white transition-colors hover:bg-[#00796E]"
                  href="#contacto"
                >
                  Solicitar una demostración
                  <Arrow />
                </a>
                <a
                  className="inline-flex items-center justify-center rounded-full border border-brand-navy/20 px-7 py-3.5 text-sm font-semibold text-brand-navy transition-colors hover:border-brand-navy"
                  href="#servicios"
                >
                  Conocer los módulos
                </a>
              </div>

              <p className="mt-4 flex items-center gap-2 text-[11px] font-medium uppercase tracking-[0.14em] text-slate-500">
                <span aria-hidden="true" className="h-1.5 w-1.5 bg-brand-teal" />
                Dos años en el mercado venezolano
              </p>

              <ul className="mt-8 grid max-w-xl grid-cols-1 gap-x-8 gap-y-3 border-t border-slate-200 pt-6 text-sm sm:grid-cols-2">
                {[
                  "Portal del deudor con enlace seguro",
                  "Acuerdos firmados con evidencia",
                  "Pagos con tasa registrada",
                  "Cierre diario y trazabilidad",
                ].map((item) => (
                  <li className="flex items-start gap-2.5 text-slate-700" key={item}>
                    <Check className="mt-0.5" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>

            {/* Panel de ejemplo */}
            <div className="relative mx-auto w-full max-w-md lg:max-w-none">
              <div
                aria-hidden="true"
                className="absolute inset-0 translate-x-4 translate-y-4 bg-brand-mist"
              />

              <div className="relative border border-slate-200 bg-white">
                <div className="flex items-center justify-between bg-brand-navy px-5 py-3">
                  <span className="text-[10px] font-semibold uppercase tracking-[0.18em] text-white">
                    Cartera del día
                  </span>
                  <span className="text-[10px] text-white/50">
                    Ejemplo de operación
                  </span>
                </div>

                <div className="px-5 py-5">
                  <div className="flex items-end justify-between border-b border-slate-100 pb-4">
                    <div>
                      <p className="text-[10px] uppercase tracking-[0.14em] text-slate-500">
                        Saldo exigible
                      </p>
                      <p className="mt-1 text-xl font-semibold tabular-nums text-brand-navy">
                        USD 184.320,00
                      </p>
                    </div>
                    <p className="text-[10px] text-slate-500">
                      12 gestiones hoy
                    </p>
                  </div>

                  <ul className="divide-y divide-slate-100">
                    <DebtorRow
                      amount="USD 4.820,00"
                      name="Comercial Andina C.A."
                      note="Vencido · 45 días"
                      tone="amber"
                    />
                    <DebtorRow
                      amount="USD 310,00"
                      name="María Rondón"
                      note="Promesa de pago · hoy"
                      tone="teal"
                    />
                    <DebtorRow
                      amount="USD 2.150,00"
                      name="Inversiones Delta"
                      note="Abono parcial registrado"
                      tone="slate"
                    />
                  </ul>

                  <div className="mt-4 flex items-center gap-3 border border-slate-200 bg-brand-mist px-3 py-2.5">
                    <Check className="h-4 w-4" />
                    <div>
                      <p className="text-[9px] font-semibold uppercase tracking-[0.16em] text-slate-500">
                        Acuerdo firmado
                      </p>
                      <p className="mt-0.5 text-[11px] font-medium text-brand-navy">
                        María Rondón · USD 310,00 · 12 dic 2026
                      </p>
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-between border-t border-slate-200 px-5 py-3">
                  <span className="text-[10px] text-slate-500">
                    Urgencia · valor · contactabilidad
                  </span>
                  <span className="text-[10px] font-semibold uppercase tracking-wide text-brand-teal">
                    Abrir cartera
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Accesos rápidos */}
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <div className="relative z-20 grid border border-slate-200 bg-white sm:grid-cols-2 lg:grid-cols-4">
              {QUICK_LINKS.map((link) => {
                const content = (
                  <>
                    <span className="flex items-center justify-between gap-3">
                      <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-brand-navy">
                        {link.title}
                      </span>
                      <span className="text-brand-teal">
                        <Arrow className="h-3.5 w-3.5" />
                      </span>
                    </span>
                    <span className="mt-1.5 block text-xs text-slate-500">
                      {link.description}
                    </span>
                  </>
                );

                return link.href.startsWith("#") ? (
                  <a
                    className="group border-b border-slate-200 px-6 py-5 transition-colors last:border-b-0 hover:bg-brand-mist sm:border-r sm:last:border-r-0 lg:border-b-0"
                    href={link.href}
                    key={link.title}
                  >
                    {content}
                  </a>
                ) : (
                  <Link
                    className="group border-b border-slate-200 px-6 py-5 transition-colors last:border-b-0 hover:bg-brand-mist sm:border-r sm:last:border-r-0 lg:border-b-0"
                    href={link.href}
                    key={link.title}
                  >
                    {content}
                  </Link>
                );
              })}
            </div>
          </div>
        </section>

        {/* ---------------- Canales ---------------- */}
        <section className="border-b border-slate-200 bg-white">
          <div className="mx-auto flex max-w-7xl flex-col gap-6 px-4 py-9 sm:px-6 lg:flex-row lg:items-center lg:justify-between lg:px-8">
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-slate-500">
                Canales conectados
              </p>
              <p className="mt-1 text-sm font-medium text-brand-navy">
                Una sola bandeja para todo el equipo
              </p>
            </div>

            <div className="grid grid-cols-2 gap-x-8 gap-y-4 sm:flex sm:flex-wrap sm:items-center sm:gap-x-12">
              {CHANNELS.map((channel) => (
                <div className="flex items-center gap-2.5" key={channel.name}>
                  <Image
                    alt=""
                    className="h-6 w-6"
                    height={24}
                    src={channel.src}
                    unoptimized
                    width={24}
                  />
                  <span className="text-xs font-medium text-slate-600">
                    {channel.name}
                  </span>
                </div>
              ))}
            </div>

            <p className="text-[11px] text-slate-500">
              Moneda base USD · Bolívares solo con tasa registrada
            </p>
          </div>
        </section>

        {/* ---------------- Servicios ---------------- */}
        <section
          className="scroll-mt-24 bg-brand-mist py-20"
          id="servicios"
        >
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <SectionHead
              intro="Cada módulo reemplaza una planilla o un archivo aparte. La cartera, la conversación, el acuerdo y el pago viven en el mismo registro del deudor."
              kicker="Servicios"
              title="Una operación de cobranza completa"
            />

            <div className="mt-12 grid grid-cols-1 gap-6 lg:grid-cols-3">
              {FEATURED_SERVICES.map((service) => (
                <article
                  className="flex scroll-mt-28 flex-col border border-slate-200 border-t-2 border-t-brand-teal bg-white p-7"
                  id={service.id}
                  key={service.id}
                >
                  <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-slate-400">
                    {service.index} · Módulo
                  </p>
                  <h3 className="mt-3 text-lg font-semibold text-brand-navy">
                    {service.title}
                  </h3>
                  <p className="mt-3 text-sm leading-relaxed text-slate-600">
                    {service.description}
                  </p>
                  <ul className="mt-5 space-y-2 text-xs font-medium text-slate-600">
                    {service.points.map((point) => (
                      <li className="flex items-start gap-2" key={point}>
                        <Check className="mt-0.5 h-3.5 w-3.5" />
                        {point}
                      </li>
                    ))}
                  </ul>
                  <div className="mt-auto pt-6">
                    <a
                      className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.12em] text-brand-teal hover:underline"
                      href="#contacto"
                    >
                      Ver en la demo
                      <Arrow className="h-3.5 w-3.5" />
                    </a>
                  </div>
                </article>
              ))}
            </div>

            <div className="mt-12">
              <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-slate-500">
                También incluye
              </p>
              <div className="mt-4 grid grid-cols-1 border-t border-slate-300 sm:grid-cols-2 lg:grid-cols-5">
                {OTHER_SERVICES.map((service) => (
                  <article
                    className="scroll-mt-28 border-b border-slate-300 py-5 sm:px-5 sm:first:pl-0 lg:border-b-0 lg:border-r lg:last:border-r-0 lg:first:pl-0"
                    id={service.id}
                    key={service.id}
                  >
                    <p className="text-[10px] font-semibold tabular-nums text-brand-teal">
                      {service.index}
                    </p>
                    <h3 className="mt-2 text-sm font-semibold text-brand-navy">
                      {service.title}
                    </h3>
                    <p className="mt-1.5 text-xs leading-relaxed text-slate-600">
                      {service.description}
                    </p>
                  </article>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* ---------------- Cómo funciona ---------------- */}
        <section className="scroll-mt-24 bg-white py-20" id="como-funciona">
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <SectionHead
              intro="Cuatro pasos con un responsable claro en cada uno. Sin estados inventados ni cifras que nadie puede sostener."
              kicker="Método"
              title="Del archivo de cartera al cierre del día"
            />

            <ol className="relative mt-14 grid grid-cols-1 gap-10 md:grid-cols-2 lg:grid-cols-4">
              <div
                aria-hidden="true"
                className="absolute left-0 right-0 top-5 hidden border-t border-slate-200 lg:block"
              />
              {STEPS.map((step, index) => (
                <li className="relative" key={step.title}>
                  <span className="flex h-10 w-10 items-center justify-center rounded-full border border-brand-teal bg-white text-sm font-semibold text-brand-teal">
                    {index + 1}
                  </span>
                  <p className="mt-5 text-[11px] font-semibold uppercase tracking-[0.14em] text-slate-500">
                    Paso {index + 1}
                  </p>
                  <h3 className="mt-2 text-sm font-semibold text-brand-navy">
                    {step.title}
                  </h3>
                  <p className="mt-2 text-[13px] leading-relaxed text-slate-600">
                    {step.description}
                  </p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* ---------------- Acuerdos ---------------- */}
        <section className="bg-brand-mist py-20" id="plataforma">
          <div className="mx-auto grid max-w-7xl items-center gap-14 px-4 sm:px-6 lg:grid-cols-2 lg:px-8">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-brand-teal">
                Acuerdos con evidencia
              </p>
              <h2 className="mt-4 text-2xl font-semibold uppercase leading-tight tracking-tight text-brand-navy sm:text-[2.15rem]">
                Una promesa de pago no es un mensaje: es un registro firmado
              </h2>
              <p className="mt-5 text-sm leading-relaxed text-slate-600 sm:text-base">
                El gestor registra monto y fecha. El deudor la acepta en su portal
                con nombre, fecha e IP, y el texto del acuerdo queda congelado. Si
                después hay que renegociar, se crea un acuerdo nuevo con su propio
                registro.
              </p>

              <ul className="mt-7 space-y-3 text-sm text-slate-700">
                {[
                  "Solo se firman promesas abiertas de hoy en adelante.",
                  "La firma es idempotente: repetirla no duplica el comprobante.",
                  "El equipo ve la evidencia en la ficha del deudor.",
                  "El comprobante conserva el texto aceptado.",
                ].map((item) => (
                  <li className="flex items-start gap-2.5" key={item}>
                    <Check className="mt-0.5" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>

              <a
                className="mt-8 inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.12em] text-brand-navy underline decoration-brand-teal decoration-2 underline-offset-8 hover:text-brand-teal"
                href="#contacto"
              >
                Ver el flujo con su cartera
                <Arrow />
              </a>
            </div>

            <div className="border border-slate-200 bg-white">
              <div className="flex items-start justify-between border-b border-slate-200 px-6 py-5">
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-slate-500">
                    Acuerdo de pago
                  </p>
                  <p className="mt-1 text-lg font-semibold text-brand-navy">
                    Promesa #PTP-2481
                  </p>
                </div>
                <span className="inline-flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-brand-teal">
                  <Check className="h-3.5 w-3.5" />
                  Firmado
                </span>
              </div>

              <dl className="divide-y divide-slate-100 px-6 text-sm">
                <AgreementRow label="Deudor" value="María Rondón" />
                <AgreementRow label="Monto" value="USD 310,00" strong />
                <AgreementRow label="Compromiso" value="12 de diciembre de 2026" />
                <AgreementRow label="Canal" value="WhatsApp Business" />
              </dl>

              <div className="m-6 border border-slate-200 bg-brand-mist p-5">
                <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-500">
                  Aceptación del deudor
                </p>
                <p className="mt-2 text-sm font-semibold text-slate-800">
                  María Rondón
                </p>
                <p className="mt-0.5 text-[11px] text-slate-500">
                  08/12/2026 · 10:42 · IP registrada
                </p>
                <p className="mt-3 border-t border-slate-200 pt-3 text-[11px] leading-relaxed text-slate-500">
                  Texto del acuerdo congelado al momento de la firma.
                </p>
              </div>

              <p className="px-6 pb-4 text-[10px] uppercase tracking-[0.14em] text-slate-400">
                Ejemplo de operación
              </p>
            </div>
          </div>
        </section>

        {/* ---------------- Agenda ---------------- */}
        <section className="bg-white py-20">
          <div className="mx-auto grid max-w-7xl items-center gap-14 px-4 sm:px-6 lg:grid-cols-2 lg:px-8">
            <div className="order-2 lg:order-1">
              <div className="border border-slate-200 bg-white">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
                  <div>
                    <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-500">
                      Agenda del equipo
                    </p>
                    <p className="mt-1 text-sm font-semibold text-brand-navy">
                      Semana del 8 de diciembre
                    </p>
                  </div>
                  <div className="flex border border-slate-200 text-[10px] font-semibold">
                    <span className="bg-brand-navy px-2.5 py-1.5 text-white">
                      Mis llamadas
                    </span>
                    <span className="px-2.5 py-1.5 text-slate-500">Todas</span>
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-2.5 p-5">
                  {[
                    {
                      day: "Lun 08",
                      slots: [
                        { time: "09:00", label: "Cupo libre", free: true },
                        { time: "10:30", label: "María Rondón", free: false },
                        { time: "14:00", label: "Cupo libre", free: true },
                      ],
                    },
                    {
                      day: "Mar 09",
                      slots: [
                        { time: "09:00", label: "Comercial Andina", free: false },
                        { time: "10:30", label: "Cupo libre", free: true },
                        { time: "14:00", label: "J. Pérez", free: false },
                      ],
                    },
                    {
                      day: "Mié 10",
                      slots: [
                        { time: "09:00", label: "Cupo libre", free: true },
                        { time: "10:30", label: "Cupo libre", free: true },
                        { time: "14:00", label: "Cupo libre", free: true },
                      ],
                    },
                  ].map((column) => (
                    <div key={column.day}>
                      <p className="mb-2 text-center text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                        {column.day}
                      </p>
                      <div className="space-y-2">
                        {column.slots.map((slot) => (
                          <div
                            className={`border px-2 py-2 text-center ${
                              slot.free
                                ? "border-dashed border-slate-300 bg-white text-slate-400"
                                : "border-brand-teal/30 bg-[#E6F4F3] text-brand-navy"
                            }`}
                            key={`${column.day}-${slot.time}`}
                          >
                            <p className="text-[10px] font-semibold tabular-nums">
                              {slot.time}
                            </p>
                            <p className="mt-0.5 truncate text-[9px] leading-tight">
                              {slot.label}
                            </p>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 px-5 py-3 text-[10px] text-slate-500">
                  <span>Cupos de 30 min · Lun a sáb</span>
                  <span className="font-semibold text-brand-teal">
                    Cerrar: cumplida / no asistió
                  </span>
                </div>
                <p className="px-5 pb-4 text-[10px] uppercase tracking-[0.14em] text-slate-400">
                  Ejemplo de operación
                </p>
              </div>
            </div>

            <div className="order-1 lg:order-2">
              <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-brand-teal">
                Agenda de llamadas
              </p>
              <h2 className="mt-4 text-2xl font-semibold uppercase leading-tight tracking-tight text-brand-navy sm:text-[2.15rem]">
                El deudor reserva. El gestor llega con el contexto.
              </h2>
              <p className="mt-5 text-sm leading-relaxed text-slate-600 sm:text-base">
                El portal ofrece cupos reales del gestor asignado, con la zona
                horaria del negocio. No hay ida y vuelta de mensajes para cuadrar
                una hora, y cada cita queda con su resultado.
              </p>

              <ul className="mt-7 space-y-3 text-sm text-slate-700">
                {[
                  "Cupos de 30 minutos, de lunes a sábado.",
                  "Mínimo dos horas de anticipación para reservar.",
                  "Una cita abierta por deudor y un cupo por gestor.",
                  "El gestor la cierra como cumplida, no asistió o cancelada.",
                ].map((item) => (
                  <li className="flex items-start gap-2.5" key={item}>
                    <Check className="mt-0.5" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>

        {/* ---------------- Analítica y controles ---------------- */}
        <section className="scroll-mt-24 bg-brand-navy py-20 text-white" id="seguridad">
          <div className="mx-auto grid max-w-7xl gap-12 px-4 sm:px-6 lg:grid-cols-12 lg:items-start lg:gap-16 lg:px-8">
            <div className="lg:col-span-5">
              <p className="text-[11px] font-semibold uppercase tracking-[0.22em] text-[#7FD8CF]">
                Analítica y control
              </p>
              <h2 className="mt-4 text-2xl font-semibold uppercase leading-tight tracking-tight sm:text-[2.15rem]">
                Números que salen de su operación
              </h2>
              <p className="mt-5 text-sm leading-relaxed text-white/65 sm:text-base">
                Los reportes se filtran por el espacio activo. Si un bloque no
                puede calcularse, se nombra el error en vez de mostrar un cero
                engañoso.
              </p>
              <a
                className="mt-7 inline-flex items-center gap-2 border-b border-[#7FD8CF] pb-1 text-xs font-semibold uppercase tracking-[0.12em] text-[#7FD8CF] transition-colors hover:text-white"
                href="#contacto"
              >
                Ver un reporte de ejemplo
                <Arrow className="h-3.5 w-3.5" />
              </a>
            </div>

            <div className="lg:col-span-7">
              <div className="border-t border-white/15">
                {CONTROLS.map((control, index) => (
                  <div
                    className="flex gap-6 border-b border-white/15 py-5"
                    key={control.title}
                  >
                    <span className="w-8 shrink-0 text-xs font-semibold tabular-nums text-[#7FD8CF]">
                      {String(index + 1).padStart(2, "0")}
                    </span>
                    <div>
                      <h3 className="text-sm font-semibold">{control.title}</h3>
                      <p className="mt-1.5 text-xs leading-relaxed text-white/55">
                        {control.description}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* ---------------- CTA ---------------- */}
        <section className="bg-brand-teal py-14 text-white">
          <div className="mx-auto flex max-w-7xl flex-col items-start justify-between gap-7 px-4 sm:px-6 md:flex-row md:items-center lg:px-8">
            <div>
              <h2 className="text-xl font-semibold uppercase tracking-tight sm:text-2xl">
                ¿Necesita ordenar su cobranza este trimestre?
              </h2>
              <p className="mt-2 max-w-2xl text-sm text-white/80">
                Revisamos su cartera actual y le mostramos cómo quedaría la cola
                del día, los acuerdos y el cierre.
              </p>
            </div>
            <div className="flex flex-col gap-3 sm:flex-row">
              <a
                className="inline-flex items-center justify-center rounded-full bg-white px-6 py-3 text-sm font-semibold text-brand-navy transition-colors hover:bg-brand-mist"
                href="#contacto"
              >
                Agendar demostración
              </a>
              <a
                className="inline-flex items-center justify-center rounded-full border border-white/50 px-6 py-3 text-sm font-semibold text-white transition-colors hover:bg-white/10"
                href="https://wa.me/584222433946"
                rel="noreferrer"
                target="_blank"
              >
                Escribir por WhatsApp
              </a>
            </div>
          </div>
        </section>

        {/* ---------------- Contacto ---------------- */}
        <section className="scroll-mt-24 bg-white py-20" id="contacto">
          <div className="mx-auto grid max-w-7xl gap-12 px-4 sm:px-6 lg:grid-cols-12 lg:items-start lg:px-8">
            <div className="lg:col-span-5">
              <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-brand-teal">
                Contacto
              </p>
              <h2 className="mt-4 text-2xl font-semibold uppercase leading-tight tracking-tight text-brand-navy sm:text-[2.15rem]">
                Cuéntenos cómo cobra hoy
              </h2>
              <p className="mt-5 text-sm leading-relaxed text-slate-600 sm:text-base">
                Déjenos sus datos. Coordinamos una demostración con su equipo y
                revisamos cartera, canales, acuerdos y reportes con casos reales de
                su operación.
              </p>

              <dl className="mt-8 border-t border-slate-200 text-sm">
                <div className="flex items-start gap-4 border-b border-slate-200 py-4">
                  <dt className="w-20 shrink-0 text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-500">
                    Correo
                  </dt>
                  <dd>
                    <a
                      className="font-medium text-brand-navy hover:text-brand-teal"
                      href="mailto:contacto@nexusbpo.space"
                    >
                      contacto@nexusbpo.space
                    </a>
                  </dd>
                </div>
                <div className="flex items-start gap-4 border-b border-slate-200 py-4">
                  <dt className="w-20 shrink-0 text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-500">
                    Teléfono
                  </dt>
                  <dd>
                    <a
                      className="font-medium text-brand-navy hover:text-brand-teal"
                      href="tel:+584222433946"
                    >
                      +58 422 2433946
                    </a>
                  </dd>
                </div>
                <div className="flex items-start gap-4 border-b border-slate-200 py-4">
                  <dt className="w-20 shrink-0 text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-500">
                    Horario
                  </dt>
                  <dd className="text-slate-700">
                    Lunes a sábado, 9:00 a 18:00 (America/Caracas)
                  </dd>
                </div>
                <div className="flex items-start gap-4 py-4">
                  <dt className="w-20 shrink-0 text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-500">
                    Ubicación
                  </dt>
                  <dd className="text-slate-700">Caracas, Venezuela</dd>
                </div>
              </dl>

              <div className="mt-7 border-l-2 border-brand-teal bg-brand-mist px-5 py-4">
                <p className="text-xs font-semibold text-brand-navy">
                  ¿Ya es cliente y busca su acuerdo?
                </p>
                <p className="mt-1 text-xs leading-relaxed text-slate-600">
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

      {/* ---------------- Footer ---------------- */}
      <footer className="bg-brand-navy text-white">
        <div className="mx-auto max-w-7xl px-4 py-14 sm:px-6 lg:px-8">
          <div className="flex flex-col items-center text-center">
            <Image
              alt=""
              className="h-16 w-16 object-contain"
              height={64}
              src="/brand/nexus-bpo-symbol.png"
              width={64}
            />
            <p className="mt-4 text-lg font-semibold uppercase tracking-[0.14em]">
              Nexus
            </p>
            <p className="mt-1 text-[10px] font-medium uppercase tracking-[0.2em] text-white/45">
              BPO
            </p>
            <p className="mt-4 max-w-md text-xs leading-relaxed text-white/55">
              Firma venezolana con dos años acompañando operaciones de cobranza.
              Caracas, Venezuela.
            </p>
          </div>

          <div className="mt-12 grid grid-cols-2 gap-10 border-t border-white/10 pt-10 md:grid-cols-4">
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

          <div className="mt-10 flex flex-col items-center justify-between gap-4 border-t border-white/10 pt-6 text-[11px] text-white/40 sm:flex-row">
            <p>© 2026 Nexus BPO · Caracas, Venezuela</p>
            <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2">
              <span>Cloud API oficial</span>
              <span>SSL 256-bit</span>
              <Link className="hover:text-white" href="/eliminacion-de-datos">
                Eliminación de datos
              </Link>
              <Link className="hover:text-white" href="/signup">
                Crear cuenta
              </Link>
            </div>
          </div>
        </div>
      </footer>

      <a
        aria-label="Escribir por WhatsApp"
        className="fixed bottom-5 right-5 z-50 flex h-14 w-14 items-center justify-center rounded-full border border-slate-200 bg-white shadow-[0_10px_30px_rgba(8,29,54,0.22)] transition-transform hover:scale-105"
        href="https://wa.me/584222433946"
        rel="noreferrer"
        target="_blank"
      >
        <Image
          alt=""
          className="h-8 w-8"
          height={32}
          src="/logos/whatsapp.svg"
          unoptimized
          width={32}
        />
      </a>
    </div>
  );
}

function DebtorRow({
  name,
  note,
  amount,
  tone,
}: {
  name: string;
  note: string;
  amount: string;
  tone: "amber" | "teal" | "slate";
}) {
  const tones = {
    amber: "bg-amber-400",
    teal: "bg-brand-teal",
    slate: "bg-slate-300",
  } as const;

  return (
    <li className="flex items-center gap-3 py-3">
      <span className={`h-8 w-0.5 shrink-0 ${tones[tone]}`} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-xs font-semibold text-brand-navy">{name}</p>
        <p className="mt-0.5 text-[10px] text-slate-500">{note}</p>
      </div>
      <span className="shrink-0 text-[11px] font-semibold tabular-nums text-slate-700">
        {amount}
      </span>
    </li>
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
    <div className="flex items-baseline justify-between gap-4 py-2.5">
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd
        className={
          strong
            ? "text-sm font-semibold tabular-nums text-brand-navy"
            : "text-sm font-medium text-slate-800"
        }
      >
        {value}
      </dd>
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
      <h3 className="text-[10px] font-semibold uppercase tracking-[0.18em] text-white/45">
        {title}
      </h3>
      <ul className="mt-4 space-y-2.5 text-xs text-white/65">
        {links.map((link) =>
          link.href.startsWith("#") ? (
            <li key={link.label}>
              <a className="transition-colors hover:text-white" href={link.href}>
                {link.label}
              </a>
            </li>
          ) : (
            <li key={link.label}>
              <Link className="transition-colors hover:text-white" href={link.href}>
                {link.label}
              </Link>
            </li>
          ),
        )}
      </ul>
    </div>
  );
}
