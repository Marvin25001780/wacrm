import Link from "next/link";

import { ContactForm } from "@/components/marketing/contact-form";

// ============================================================
// Landing pública de Nexus CRM.
//
// Composición institucional de cobranza: azul marino, blanco y
// azul de acento. Sin CDN, sin imágenes externas y sin promesas
// que el producto no cumpla: cada bloque describe una función
// que existe en el CRM de cobranza.
//
// Los valores de los paneles son ejemplos de operación y están
// marcados como tales. No representan métricas de la empresa.
// ============================================================

const LANDING_CSS = `
  html { scroll-behavior: smooth; }
  .lp-grid {
    background-image:
      linear-gradient(to right, rgba(255,255,255,0.10) 1px, transparent 1px),
      linear-gradient(to bottom, rgba(255,255,255,0.10) 1px, transparent 1px);
    background-size: 56px 56px;
    mask-image: radial-gradient(ellipse at 70% 20%, black 20%, transparent 75%);
  }
  .lp-summary { list-style: none; }
  .lp-summary::-webkit-details-marker { display: none; }
  .lp-rise { animation: lp-rise 0.7s cubic-bezier(0.22, 1, 0.36, 1) both; }
  .lp-rise-2 { animation: lp-rise 0.7s cubic-bezier(0.22, 1, 0.36, 1) 0.12s both; }
  @keyframes lp-rise {
    from { opacity: 0; transform: translateY(14px); }
    to { opacity: 1; transform: translateY(0); }
  }
  @media (prefers-reduced-motion: reduce) {
    html { scroll-behavior: auto; }
    .lp-rise, .lp-rise-2 { animation: none; }
  }
`;

type IconName =
  | "wallet"
  | "chat"
  | "signature"
  | "calendar"
  | "chart"
  | "link"
  | "shield"
  | "gauge";

const ICON_PATHS: Record<IconName, string> = {
  wallet:
    "M3 7a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v1h-3a3 3 0 0 0 0 6h3v1a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Zm14 3h4v4h-4a2 2 0 0 1 0-4Z",
  chat: "M4 5h16v10H8l-4 4V5Z",
  signature: "M4 17c3 0 3-8 6-8s3 8 6 8 3-3 4-3M4 20h16",
  calendar: "M5 6h14v14H5V6Zm0 4h14M8 4v4m8-4v4",
  chart: "M4 19V5m0 14h16M8 16v-4m4 4V8m4 8v-6",
  link: "M10 13a4 4 0 0 0 5.7 0l2.3-2.3A4 4 0 0 0 12.3 5L11 6.3M14 11a4 4 0 0 0-5.7 0L6 13.3A4 4 0 0 0 11.7 19L13 17.7",
  shield: "M12 3 5 6v6c0 4 3 7 7 9 4-2 7-5 7-9V6l-7-3Zm-3 9 2 2 4-4",
  gauge: "M12 13l4-4M5 19a8 8 0 1 1 14 0",
};

function Icon({
  name,
  className = "h-5 w-5",
}: {
  name: IconName;
  className?: string;
}) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      fill="none"
      stroke="currentColor"
      viewBox="0 0 24 24"
    >
      <path
        d={ICON_PATHS[name]}
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.8"
      />
    </svg>
  );
}

function Check({ className = "text-brand-blue" }: { className?: string }) {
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

type Service = {
  id: string;
  icon: IconName;
  title: string;
  description: string;
  points: [string, string];
};

const SERVICES: Service[] = [
  {
    id: "cartera",
    icon: "wallet",
    title: "Cartera y priorización",
    description:
      "Importe saldos, vencimientos y responsables. La cola del día se ordena por urgencia, valor, propensión y contactabilidad.",
    points: ["Un gestor asignado por deudor", "Saldos en USD, sin conversión inventada"],
  },
  {
    id: "bandeja",
    icon: "chat",
    title: "Bandeja omnicanal",
    description:
      "WhatsApp, Instagram, Messenger y TikTok en una sola cola. Cada conversación se cruza con su deudor por contacto o teléfono.",
    points: ["Historial por deudor, no por número suelto", "Asignación y seguimiento del gestor"],
  },
  {
    id: "acuerdos",
    icon: "signature",
    title: "Acuerdos de pago",
    description:
      "Promesas con monto, fecha y estado. El deudor acepta desde el portal y el texto del acuerdo queda congelado como evidencia.",
    points: ["Firma con nombre, fecha e IP", "Cumplida, parcial o pendiente"],
  },
  {
    id: "agenda",
    icon: "calendar",
    title: "Agenda de llamadas",
    description:
      "El deudor reserva un cupo de 30 minutos con su gestor, de lunes a sábado. El equipo cierra la cita con su resultado.",
    points: ["Sin choques de cupo por gestor", "Zona horaria del negocio"],
  },
  {
    id: "conciliacion",
    icon: "chart",
    title: "Pagos y conciliación",
    description:
      "Registre pagos en USD o bolívares con tasa, fecha y origen. Si no hay tasa cargada, el sistema no convierte: no inventa cifras.",
    points: ["Tasa desde el registro de cambios", "Correcciones con motivo y auditoría"],
  },
  {
    id: "portal",
    icon: "link",
    title: "Portal del deudor",
    description:
      "Un enlace con token muestra solo el saldo, los acuerdos y las citas de ese deudor. Nunca documento, teléfono ni datos de terceros.",
    points: ["Sin inicio de sesión para el deudor", "Consultas acotadas a su propio registro"],
  },
  {
    id: "analitica",
    icon: "gauge",
    title: "Analítica de cobranza",
    description:
      "Recuperación, promesas cumplidas y contacto efectivo por período, filtrados por el espacio activo de la operación.",
    points: ["Bloques con error identificado", "Sin cifras cuando falta la fuente"],
  },
  {
    id: "controles",
    icon: "shield",
    title: "Controles y cierre diario",
    description:
      "El cierre del día es de solo lectura y corta a las 00:00 de Caracas. Las correcciones de dinero quedan registradas con su motivo.",
    points: ["Corrección de dinero solo para administradores", "Historial de cada gestión"],
  },
];

const NAV_SERVICES = SERVICES.filter((service) =>
  ["cartera", "bandeja", "acuerdos", "agenda", "conciliacion", "portal"].includes(
    service.id,
  ),
);

const STEPS = [
  {
    title: "Cargue su cartera",
    description:
      "Saldos, vencimientos y gestores. La moneda base es USD y cada deudor queda con un responsable.",
  },
  {
    title: "Priorice el día",
    description:
      "El sistema ordena la cola por urgencia, valor y contactabilidad. El gestor sabe por dónde empezar.",
  },
  {
    title: "Gestione y acuerde",
    description:
      "Conversación omnicanal, promesa de pago con monto y fecha, y firma del deudor en su portal.",
  },
  {
    title: "Concilie y cierre",
    description:
      "Pago con tasa registrada, cierre diario de solo lectura y ajustes con motivo auditado.",
  },
];

const CONTROLS: { title: string; description: string; icon: IconName }[] = [
  {
    title: "Aislamiento por espacio",
    icon: "shield",
    description:
      "Cada tabla tiene RLS. Una consulta sin la política del espacio devuelve cero filas, incluso contra la API.",
  },
  {
    title: "Portal sin datos sensibles",
    icon: "link",
    description:
      "El token identifica al deudor. Las funciones del portal no aceptan un identificador ajeno ni exponen documentos o teléfonos.",
  },
  {
    title: "Correcciones trazables",
    icon: "signature",
    description:
      "Cambiar o anular un pago exige motivo y permisos de administrador. El antes y el después quedan en el historial.",
  },
  {
    title: "Cierre diario inmutable",
    icon: "calendar",
    description:
      "El corte es de solo lectura. Recalcular la prioridad es una acción manual y explícita, no un efecto invisible.",
  },
];

export function Landing() {
  return (
    <div className="min-h-screen bg-white text-slate-900">
      <style>{LANDING_CSS}</style>

      <a
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-[60] focus:rounded-md focus:bg-brand-navy focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-white"
        href="#contenido"
      >
        Ir al contenido
      </a>

      {/* ---------------- Barra superior ---------------- */}
      <div className="bg-brand-navy text-white">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 py-2 text-[11px] sm:px-6 lg:px-8">
          <div className="flex items-center gap-5">
            <a
              className="inline-flex items-center gap-1.5 font-medium text-white/80 transition-colors hover:text-white"
              href="tel:+584222433946"
            >
              <svg
                aria-hidden="true"
                className="h-3.5 w-3.5"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  d="M3 5c0 8.3 6.7 15 15 15h3v-4l-4-1-2 2a12 12 0 0 1-9-9l2-2-1-4H3v3Z"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="1.8"
                />
              </svg>
              +58 422 2433946
            </a>
            <a
              className="hidden items-center gap-1.5 font-medium text-white/80 transition-colors hover:text-white sm:inline-flex"
              href="mailto:contacto@nexusbpo.space"
            >
              contacto@nexusbpo.space
            </a>
          </div>
          <div className="flex items-center gap-4">
            <span className="hidden text-white/50 md:inline">
              Lun a sáb · 9:00 a 18:00 (Caracas)
            </span>
            <Link
              className="font-semibold text-white transition-colors hover:text-white/80"
              href="/login"
            >
              Acceso clientes
            </Link>
          </div>
        </div>
      </div>

      {/* ---------------- Cabecera ---------------- */}
      <header className="sticky top-0 z-40 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-6 px-4 py-4 sm:px-6 lg:px-8">
          <Link className="flex items-center gap-3" href="/">
            <span className="flex h-10 w-10 items-center justify-center rounded-md bg-brand-navy text-lg font-black text-white">
              N
            </span>
            <span className="leading-tight">
              <span className="block text-lg font-black tracking-tight text-brand-navy">
                Nexus
              </span>
              <span className="block text-[10px] font-bold uppercase tracking-[0.18em] text-slate-500">
                CRM de cobranza
              </span>
            </span>
          </Link>

          <nav
            aria-label="Navegación principal"
            className="hidden items-center gap-7 text-sm font-semibold text-slate-700 lg:flex"
          >
            <details className="group relative">
              <summary className="lp-summary flex cursor-pointer items-center gap-1.5 py-2 transition-colors hover:text-brand-blue">
                Servicios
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
              <div className="absolute left-0 top-full z-50 w-72 rounded-lg border border-slate-200 bg-white p-2 shadow-xl shadow-slate-900/10">
                {NAV_SERVICES.map((service) => (
                  <a
                    className="flex items-start gap-3 rounded-md px-3 py-2.5 transition-colors hover:bg-brand-sky"
                    href={`#${service.id}`}
                    key={service.id}
                  >
                    <span className="mt-0.5 text-brand-blue">
                      <Icon className="h-4 w-4" name={service.icon} />
                    </span>
                    <span>
                      <span className="block text-sm font-bold text-slate-900">
                        {service.title}
                      </span>
                      <span className="mt-0.5 block text-[11px] leading-snug text-slate-500">
                        {service.points[0]}
                      </span>
                    </span>
                  </a>
                ))}
              </div>
            </details>
            <a className="py-2 transition-colors hover:text-brand-blue" href="#plataforma">
              Plataforma
            </a>
            <a
              className="py-2 transition-colors hover:text-brand-blue"
              href="#como-funciona"
            >
              Cómo funciona
            </a>
            <a className="py-2 transition-colors hover:text-brand-blue" href="#seguridad">
              Seguridad
            </a>
            <a className="py-2 transition-colors hover:text-brand-blue" href="#contacto">
              Contacto
            </a>
          </nav>

          <div className="flex items-center gap-3">
            <a
              className="hidden rounded-md bg-brand-blue px-5 py-2.5 text-sm font-bold text-white transition-colors hover:bg-[#0f5496] sm:inline-flex"
              href="#contacto"
            >
              Solicitar demostración
            </a>

            <details className="group relative lg:hidden">
              <summary className="lp-summary flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-300 px-3 py-2 text-sm font-bold text-slate-700">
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
              <div className="absolute right-0 top-full z-50 mt-2 w-72 rounded-lg border border-slate-200 bg-white p-2 shadow-xl shadow-slate-900/10">
                {NAV_SERVICES.map((service) => (
                  <a
                    className="block rounded-md px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-brand-sky"
                    href={`#${service.id}`}
                    key={service.id}
                  >
                    {service.title}
                  </a>
                ))}
                <div className="my-1 border-t border-slate-100" />
                <a
                  className="block rounded-md px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-brand-sky"
                  href="#plataforma"
                >
                  Plataforma
                </a>
                <a
                  className="block rounded-md px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-brand-sky"
                  href="#como-funciona"
                >
                  Cómo funciona
                </a>
                <a
                  className="block rounded-md px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-brand-sky"
                  href="#seguridad"
                >
                  Seguridad
                </a>
                <a
                  className="block rounded-md px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-brand-sky"
                  href="#contacto"
                >
                  Contacto
                </a>
                <a
                  className="mt-1 block rounded-md bg-brand-blue px-3 py-2 text-sm font-bold text-white"
                  href="#contacto"
                >
                  Solicitar demostración
                </a>
              </div>
            </details>
          </div>
        </div>
      </header>

      <main id="contenido">
        {/* ---------------- Hero ---------------- */}
        <section className="relative overflow-hidden bg-[#08243D] text-white">
          <div aria-hidden="true" className="lp-grid absolute inset-0" />
          <div
            aria-hidden="true"
            className="absolute -right-32 -top-32 h-[30rem] w-[30rem] rounded-full bg-brand-blue/25 blur-3xl"
          />

          <div className="relative mx-auto grid max-w-7xl items-center gap-14 px-4 py-16 sm:px-6 lg:grid-cols-12 lg:py-24">
            <div className="lg:col-span-7">
              <p className="lp-rise inline-flex items-center gap-2 border-l-2 border-brand-blue pl-3 text-xs font-bold uppercase tracking-[0.16em] text-white/70">
                Gestión de cobranza para empresas y BPOs
              </p>

              <h1 className="lp-rise mt-6 max-w-3xl text-4xl font-black leading-[1.1] tracking-tight sm:text-5xl lg:text-[3.4rem]">
                Cobranza ordenada.
                <br />
                <span className="text-[#6FB4EE]">Cartera bajo control.</span>
              </h1>

              <p className="lp-rise mt-6 max-w-2xl text-base leading-relaxed text-white/75 sm:text-lg">
                Nexus reúne cartera, conversaciones, acuerdos de pago y agenda de
                llamadas en una sola operación. Su equipo ve qué cobrar primero,
                qué se prometió y qué se pagó, sin planillas paralelas.
              </p>

              <div className="lp-rise mt-8 flex flex-col gap-3 sm:flex-row">
                <a
                  className="inline-flex items-center justify-center gap-2 rounded-md bg-brand-blue px-6 py-3.5 text-sm font-bold text-white transition-colors hover:bg-[#0f5496]"
                  href="#contacto"
                >
                  Solicitar una demostración
                  <Arrow />
                </a>
                <a
                  className="inline-flex items-center justify-center rounded-md border border-white/25 px-6 py-3.5 text-sm font-bold text-white transition-colors hover:border-white/60 hover:bg-white/5"
                  href="#plataforma"
                >
                  Conocer los módulos
                </a>
              </div>

              <ul className="lp-rise-2 mt-10 grid max-w-xl grid-cols-1 gap-x-8 gap-y-4 border-t border-white/15 pt-6 text-sm sm:grid-cols-2">
                {[
                  "Portal del deudor con enlace seguro",
                  "Acuerdos firmados con evidencia",
                  "Pagos con tasa registrada",
                  "Cierre diario y trazabilidad",
                ].map((item) => (
                  <li className="flex items-start gap-2.5" key={item}>
                    <Check className="mt-0.5 text-[#6FB4EE]" />
                    <span className="text-white/80">{item}</span>
                  </li>
                ))}
              </ul>
            </div>

            {/* Panel de ejemplo */}
            <div className="lp-rise-2 lg:col-span-5">
              <div className="rounded-xl border border-white/15 bg-white p-1.5 text-slate-900 shadow-2xl shadow-black/30">
                <div className="rounded-lg border border-slate-200">
                  <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
                    <div>
                      <p className="text-xs font-black uppercase tracking-wider text-brand-navy">
                        Cartera priorizada
                      </p>
                      <p className="text-[10px] text-slate-500">
                        Vista de ejemplo de la operación
                      </p>
                    </div>
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700">
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                      En vivo
                    </span>
                  </div>

                  <div className="grid grid-cols-3 gap-2 border-b border-slate-200 bg-slate-50 px-4 py-3">
                    <div>
                      <p className="text-[9px] font-bold uppercase tracking-wide text-slate-500">
                        Saldo
                      </p>
                      <p className="mt-0.5 text-sm font-black text-brand-navy">
                        USD 184.320
                      </p>
                    </div>
                    <div>
                      <p className="text-[9px] font-bold uppercase tracking-wide text-slate-500">
                        Gestiones
                      </p>
                      <p className="mt-0.5 text-sm font-black text-brand-navy">12</p>
                    </div>
                    <div>
                      <p className="text-[9px] font-bold uppercase tracking-wide text-slate-500">
                        Acuerdos
                      </p>
                      <p className="mt-0.5 text-sm font-black text-brand-navy">4</p>
                    </div>
                  </div>

                  <ul className="divide-y divide-slate-100">
                    <DebtorRow
                      amount="USD 4.820,00"
                      name="Comercial Andina C.A."
                      note="Vencido · 45 días"
                      tone="urgent"
                    />
                    <DebtorRow
                      amount="USD 310,00"
                      name="María Rondón"
                      note="Promesa de pago · hoy"
                      tone="promise"
                    />
                    <DebtorRow
                      amount="USD 2.150,00"
                      name="Inversiones Delta"
                      note="Abono parcial registrado"
                      tone="partial"
                    />
                  </ul>

                  <div className="flex items-center justify-between border-t border-slate-200 px-4 py-3">
                    <span className="text-[10px] text-slate-500">
                      Ordenado por urgencia, valor y contactabilidad
                    </span>
                    <span className="text-[10px] font-bold text-brand-blue">
                      Ver cola
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* ---------------- Canales ---------------- */}
        <section className="border-b border-slate-200 bg-white">
          <div className="mx-auto flex max-w-7xl flex-col items-start justify-between gap-5 px-4 py-7 sm:px-6 md:flex-row md:items-center lg:px-8">
            <p className="text-xs font-bold uppercase tracking-[0.14em] text-slate-500">
              Operación omnicanal sobre
            </p>
            <div className="flex flex-wrap items-center gap-x-8 gap-y-3 text-sm font-bold text-slate-700">
              <span className="inline-flex items-center gap-2">
                <span className="flex h-7 w-7 items-center justify-center rounded-md bg-emerald-50 text-[10px] font-black text-emerald-700">
                  WA
                </span>
                WhatsApp Business
              </span>
              <span className="inline-flex items-center gap-2">
                <span className="flex h-7 w-7 items-center justify-center rounded-md bg-pink-50 text-[10px] font-black text-pink-700">
                  IG
                </span>
                Instagram
              </span>
              <span className="inline-flex items-center gap-2">
                <span className="flex h-7 w-7 items-center justify-center rounded-md bg-blue-50 text-[10px] font-black text-blue-700">
                  FB
                </span>
                Messenger
              </span>
              <span className="inline-flex items-center gap-2">
                <span className="flex h-7 w-7 items-center justify-center rounded-md bg-slate-100 text-[10px] font-black text-slate-700">
                  TT
                </span>
                TikTok
              </span>
            </div>
            <p className="text-[11px] text-slate-500">
              Moneda base USD · Bolívares solo con tasa registrada
            </p>
          </div>
        </section>

        {/* ---------------- Servicios ---------------- */}
        <section className="bg-white py-20 scroll-mt-24" id="servicios">
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <div className="grid gap-6 border-b border-slate-200 pb-10 lg:grid-cols-12 lg:items-end">
              <div className="lg:col-span-7">
                <p className="text-xs font-bold uppercase tracking-[0.16em] text-brand-blue">
                  Servicios
                </p>
                <h2 className="mt-3 text-3xl font-black tracking-tight text-brand-navy sm:text-4xl">
                  Una operación de cobranza completa, no un chat suelto
                </h2>
              </div>
              <p className="text-base leading-relaxed text-slate-600 lg:col-span-5">
                Cada módulo reemplaza una planilla o un archivo aparte. La cartera,
                la conversación, el acuerdo y el pago viven en el mismo registro
                del deudor.
              </p>
            </div>

            <div className="mt-10 grid grid-cols-1 gap-px overflow-hidden rounded-lg border border-slate-200 bg-slate-200 sm:grid-cols-2 lg:grid-cols-4">
              {SERVICES.map((service, index) => (
                <article
                  className="group flex scroll-mt-28 flex-col bg-white p-6 transition-colors hover:bg-brand-sky/50"
                  id={service.id}
                  key={service.id}
                >
                  <div className="flex items-center justify-between">
                    <span className="flex h-10 w-10 items-center justify-center rounded-md bg-brand-sky text-brand-blue">
                      <Icon name={service.icon} />
                    </span>
                    <span className="text-xs font-black tabular-nums text-slate-300">
                      {String(index + 1).padStart(2, "0")}
                    </span>
                  </div>
                  <h3 className="mt-5 text-base font-black text-brand-navy">
                    {service.title}
                  </h3>
                  <p className="mt-2 text-sm leading-relaxed text-slate-600">
                    {service.description}
                  </p>
                  <ul className="mt-4 space-y-1.5 border-t border-slate-100 pt-4 text-[11px] font-semibold text-slate-600">
                    {service.points.map((point) => (
                      <li className="flex items-start gap-1.5" key={point}>
                        <Check className="mt-0.5 h-3.5 w-3.5" />
                        {point}
                      </li>
                    ))}
                  </ul>
                </article>
              ))}
            </div>
          </div>
        </section>

        {/* ---------------- Cómo funciona ---------------- */}
        <section className="bg-[#F4F8FC] py-20 scroll-mt-24" id="como-funciona">
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <div className="mx-auto max-w-3xl text-center">
              <p className="text-xs font-bold uppercase tracking-[0.16em] text-brand-blue">
                Cómo funciona
              </p>
              <h2 className="mt-3 text-3xl font-black tracking-tight text-brand-navy sm:text-4xl">
                Del archivo de cartera al cierre del día
              </h2>
              <p className="mt-4 text-base leading-relaxed text-slate-600">
                Cuatro pasos con un responsable claro en cada uno. Sin estados
                inventados ni cifras que nadie puede sostener.
              </p>
            </div>

            <ol className="mt-12 grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-4">
              {STEPS.map((step, index) => (
                <li
                  className="relative rounded-lg border border-slate-200 bg-white p-6"
                  key={step.title}
                >
                  <span className="flex h-9 w-9 items-center justify-center rounded-md bg-brand-navy text-sm font-black text-white">
                    {index + 1}
                  </span>
                  {index < STEPS.length - 1 ? (
                    <span
                      aria-hidden="true"
                      className="absolute -right-3 top-10 hidden h-px w-6 bg-slate-300 lg:block"
                    />
                  ) : null}
                  <h3 className="mt-5 text-base font-black text-brand-navy">
                    {step.title}
                  </h3>
                  <p className="mt-2 text-sm leading-relaxed text-slate-600">
                    {step.description}
                  </p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* ---------------- Acuerdos ---------------- */}
        <section className="bg-white py-20 scroll-mt-24" id="plataforma">
          <div className="mx-auto grid max-w-7xl items-center gap-14 px-4 sm:px-6 lg:grid-cols-2 lg:px-8">
            <div>
              <p className="text-xs font-bold uppercase tracking-[0.16em] text-brand-blue">
                Acuerdos con evidencia
              </p>
              <h2 className="mt-3 text-3xl font-black tracking-tight text-brand-navy sm:text-4xl">
                Una promesa de pago no es un mensaje: es un registro firmado
              </h2>
              <p className="mt-4 text-base leading-relaxed text-slate-600">
                El gestor registra monto y fecha. El deudor la acepta en su portal
                con nombre, fecha e IP, y el texto del acuerdo queda congelado. Si
                después hay que renegociar, se crea un acuerdo nuevo con su propio
                registro.
              </p>

              <ul className="mt-6 space-y-3 text-sm text-slate-700">
                {[
                  "Solo se firman promesas abiertas de hoy en adelante.",
                  "La firma es idempotente: repetirla no duplica el comprobante.",
                  "El equipo ve la evidencia en la ficha del deudor.",
                  "El comprobante sigue visible en la ficha del deudor.",
                ].map((item) => (
                  <li className="flex items-start gap-2.5" key={item}>
                    <Check className="mt-0.5" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>

              <a
                className="mt-8 inline-flex items-center gap-2 text-sm font-bold text-brand-blue hover:underline"
                href="#contacto"
              >
                Ver el flujo con su cartera
                <Arrow />
              </a>
            </div>

            <div className="relative">
              <div
                aria-hidden="true"
                className="absolute -left-4 -top-4 hidden h-full w-full rounded-lg border border-brand-sky bg-brand-sky/40 sm:block"
              />
              <div className="relative rounded-lg border border-slate-200 bg-white p-6 shadow-xl shadow-slate-900/5">
                <div className="flex items-start justify-between border-b border-slate-200 pb-4">
                  <div>
                    <p className="text-xs font-bold uppercase tracking-wider text-slate-500">
                      Acuerdo de pago
                    </p>
                    <p className="mt-1 text-lg font-black text-brand-navy">
                      Promesa #PTP-2481
                    </p>
                  </div>
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-bold text-emerald-700">
                    <Check className="h-3 w-3 text-emerald-600" />
                    Firmado
                  </span>
                </div>

                <dl className="divide-y divide-slate-100 text-sm">
                  <AgreementRow label="Deudor" value="María Rondón" />
                  <AgreementRow label="Monto" value="USD 310,00" strong />
                  <AgreementRow label="Compromiso" value="12 de diciembre de 2026" />
                  <AgreementRow label="Canal" value="WhatsApp Business" />
                </dl>

                <div className="mt-5 rounded-md border border-slate-200 bg-slate-50 p-4">
                  <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
                    Aceptación del deudor
                  </p>
                  <p className="mt-2 text-sm font-semibold text-slate-800">
                    María Rondón
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-500">
                    08/12/2026 · 10:42 · IP registrada
                  </p>
                  <div className="mt-3 flex items-start gap-2 border-t border-slate-200 pt-3 text-[11px] leading-relaxed text-slate-500">
                    <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-brand-blue" name="shield" />
                    Texto del acuerdo congelado al momento de la firma.
                  </div>
                </div>

                <p className="mt-4 text-center text-[10px] uppercase tracking-wide text-slate-400">
                  Vista de ejemplo
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* ---------------- Agenda ---------------- */}
        <section className="border-y border-slate-200 bg-[#F4F8FC] py-20">
          <div className="mx-auto grid max-w-7xl items-center gap-14 px-4 sm:px-6 lg:grid-cols-2 lg:px-8">
            <div className="order-2 lg:order-1">
              <div className="rounded-lg border border-slate-200 bg-white p-5 shadow-xl shadow-slate-900/5">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4">
                  <div>
                    <p className="text-xs font-bold uppercase tracking-wider text-slate-500">
                      Agenda del equipo
                    </p>
                    <p className="mt-1 text-sm font-black text-brand-navy">
                      Semana del 8 de diciembre
                    </p>
                  </div>
                  <div className="flex rounded-md border border-slate-200 p-0.5 text-[11px] font-bold">
                    <span className="rounded bg-brand-navy px-2.5 py-1 text-white">
                      Mis llamadas
                    </span>
                    <span className="px-2.5 py-1 text-slate-500">Todas</span>
                  </div>
                </div>

                <div className="mt-4 grid grid-cols-3 gap-2">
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
                      <p className="mb-2 text-center text-[10px] font-bold uppercase tracking-wide text-slate-500">
                        {column.day}
                      </p>
                      <div className="space-y-2">
                        {column.slots.map((slot) => (
                          <div
                            className={`rounded-md border px-2 py-2 text-center ${
                              slot.free
                                ? "border-dashed border-slate-300 bg-white text-slate-400"
                                : "border-brand-blue/30 bg-brand-sky text-brand-navy"
                            }`}
                            key={`${column.day}-${slot.time}`}
                          >
                            <p className="text-[10px] font-bold tabular-nums">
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

                <div className="mt-4 flex items-center justify-between border-t border-slate-200 pt-3 text-[10px] text-slate-500">
                  <span>Cupos de 30 min · Lun a sáb</span>
                  <span className="font-bold text-brand-blue">
                    Cerrar: cumplida / no asistió
                  </span>
                </div>
                <p className="mt-3 text-center text-[10px] uppercase tracking-wide text-slate-400">
                  Vista de ejemplo
                </p>
              </div>
            </div>

            <div className="order-1 lg:order-2">
              <p className="text-xs font-bold uppercase tracking-[0.16em] text-brand-blue">
                Agenda de llamadas
              </p>
              <h2 className="mt-3 text-3xl font-black tracking-tight text-brand-navy sm:text-4xl">
                El deudor reserva. El gestor llega con el contexto.
              </h2>
              <p className="mt-4 text-base leading-relaxed text-slate-600">
                El portal ofrece cupos reales del gestor asignado, con la zona
                horaria del negocio. No hay ida y vuelta de mensajes para cuadrar
                una hora, y cada cita queda con su resultado.
              </p>

              <ul className="mt-6 space-y-3 text-sm text-slate-700">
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
        <section className="bg-[#0B2A4A] py-20 text-white scroll-mt-24" id="seguridad">
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <div className="grid gap-6 lg:grid-cols-12 lg:items-end">
              <div className="lg:col-span-7">
                <p className="text-xs font-bold uppercase tracking-[0.16em] text-[#6FB4EE]">
                  Analítica y control
                </p>
                <h2 className="mt-3 text-3xl font-black tracking-tight sm:text-4xl">
                  Números que salen de su operación, no de una promesa
                </h2>
              </div>
              <p className="text-base leading-relaxed text-white/70 lg:col-span-5">
                Los reportes se filtran por el espacio activo. Si un bloque no
                puede calcularse, se nombra el error en vez de mostrar un cero
                engañoso.
              </p>
            </div>

            <div className="mt-10 grid grid-cols-1 gap-px overflow-hidden rounded-lg border border-white/15 bg-white/15 sm:grid-cols-2 lg:grid-cols-4">
              {CONTROLS.map((control) => (
                <article className="bg-[#0B2A4A] p-6" key={control.title}>
                  <span className="flex h-9 w-9 items-center justify-center rounded-md border border-white/15 bg-white/5 text-[#6FB4EE]">
                    <Icon className="h-4 w-4" name={control.icon} />
                  </span>
                  <h3 className="mt-4 text-sm font-black">{control.title}</h3>
                  <p className="mt-2 text-xs leading-relaxed text-white/60">
                    {control.description}
                  </p>
                </article>
              ))}
            </div>

            <div className="mt-8 flex flex-wrap items-center gap-x-8 gap-y-3 text-[11px] font-semibold uppercase tracking-wide text-white/50">
              <span>RLS habilitado por tabla</span>
              <span>Auditoría de correcciones</span>
              <span>Corte diario 00:00 Caracas</span>
              <span>Portal acotado por token</span>
            </div>
          </div>
        </section>

        {/* ---------------- CTA ---------------- */}
        <section className="relative overflow-hidden bg-brand-blue py-14 text-white">
          <div
            aria-hidden="true"
            className="absolute inset-y-0 right-0 w-1/2 bg-[radial-gradient(circle_at_70%_50%,rgba(255,255,255,0.18),transparent_60%)]"
          />
          <div className="relative mx-auto flex max-w-7xl flex-col items-start justify-between gap-6 px-4 sm:px-6 md:flex-row md:items-center lg:px-8">
            <div>
              <h2 className="text-2xl font-black tracking-tight sm:text-3xl">
                ¿Necesita ordenar su cobranza este trimestre?
              </h2>
              <p className="mt-2 max-w-2xl text-sm text-white/85">
                Revisamos su cartera actual y le mostramos cómo quedaría la cola
                del día, los acuerdos y el cierre.
              </p>
            </div>
            <div className="flex flex-col gap-3 sm:flex-row">
              <a
                className="inline-flex items-center justify-center rounded-md bg-white px-6 py-3 text-sm font-bold text-brand-navy transition-colors hover:bg-brand-sky"
                href="#contacto"
              >
                Agendar demostración
              </a>
              <a
                className="inline-flex items-center justify-center rounded-md border border-white/40 px-6 py-3 text-sm font-bold text-white transition-colors hover:bg-white/10"
                href="tel:+584222433946"
              >
                +58 422 2433946
              </a>
            </div>
          </div>
        </section>

        {/* ---------------- Contacto ---------------- */}
        <section className="bg-white py-20 scroll-mt-24" id="contacto">
          <div className="mx-auto grid max-w-7xl gap-12 px-4 sm:px-6 lg:grid-cols-12 lg:items-start lg:px-8">
            <div className="lg:col-span-5">
              <p className="text-xs font-bold uppercase tracking-[0.16em] text-brand-blue">
                Contacto
              </p>
              <h2 className="mt-3 text-3xl font-black tracking-tight text-brand-navy sm:text-4xl">
                Cuéntenos cómo cobra hoy y le mostramos el cambio
              </h2>
              <p className="mt-4 text-base leading-relaxed text-slate-600">
                Déjenos sus datos. Coordinamos una demostración con su equipo y
                revisamos cartera, canales, acuerdos y reportes con casos reales de
                su operación.
              </p>

              <dl className="mt-8 space-y-4 border-t border-slate-200 pt-6 text-sm">
                <div className="flex items-start gap-3">
                  <dt className="w-20 shrink-0 text-xs font-bold uppercase tracking-wide text-slate-500">
                    Correo
                  </dt>
                  <dd>
                    <a
                      className="font-semibold text-brand-blue hover:underline"
                      href="mailto:contacto@nexusbpo.space"
                    >
                      contacto@nexusbpo.space
                    </a>
                  </dd>
                </div>
                <div className="flex items-start gap-3">
                  <dt className="w-20 shrink-0 text-xs font-bold uppercase tracking-wide text-slate-500">
                    Teléfono
                  </dt>
                  <dd>
                    <a
                      className="font-semibold text-brand-blue hover:underline"
                      href="tel:+584222433946"
                    >
                      +58 422 2433946
                    </a>
                  </dd>
                </div>
                <div className="flex items-start gap-3">
                  <dt className="w-20 shrink-0 text-xs font-bold uppercase tracking-wide text-slate-500">
                    Horario
                  </dt>
                  <dd className="text-slate-700">
                    Lunes a sábado, 9:00 a 18:00 (America/Caracas)
                  </dd>
                </div>
                <div className="flex items-start gap-3">
                  <dt className="w-20 shrink-0 text-xs font-bold uppercase tracking-wide text-slate-500">
                    Cobertura
                  </dt>
                  <dd className="text-slate-700">
                    Venezuela y operaciones de cobranza en Latinoamérica
                  </dd>
                </div>
              </dl>

              <div className="mt-8 rounded-md border border-slate-200 bg-[#F4F8FC] p-4">
                <p className="text-xs font-bold text-brand-navy">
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
          <div className="grid grid-cols-2 gap-10 md:grid-cols-12">
            <div className="col-span-2 md:col-span-3">
              <div className="flex items-center gap-3">
                <span className="flex h-9 w-9 items-center justify-center rounded-md bg-white text-base font-black text-brand-navy">
                  N
                </span>
                <span className="leading-tight">
                  <span className="block text-lg font-black tracking-tight">
                    Nexus
                  </span>
                  <span className="block text-[10px] font-bold uppercase tracking-[0.18em] text-white/50">
                    CRM de cobranza
                  </span>
                </span>
              </div>
              <p className="mt-4 max-w-xs text-xs leading-relaxed text-white/60">
                Cartera, conversaciones, acuerdos de pago, agenda y conciliación
                en una sola operación de cobranza.
              </p>
              <p className="mt-6 text-[11px] text-white/40">
                © 2026 Nexus BPO · Nexus CRM
              </p>
            </div>

            <FooterColumn
              links={[
                { label: "Cartera y priorización", href: "#cartera" },
                { label: "Bandeja omnicanal", href: "#bandeja" },
                { label: "Acuerdos de pago", href: "#acuerdos" },
                { label: "Agenda de llamadas", href: "#agenda" },
                { label: "Pagos y conciliación", href: "#conciliacion" },
                { label: "Portal del deudor", href: "#portal" },
              ]}
              title="Producto"
            />

            <FooterColumn
              links={[
                { label: "Analítica de cobranza", href: "#analitica" },
                { label: "Controles y cierre", href: "#controles" },
                { label: "Cómo funciona", href: "#como-funciona" },
                { label: "Seguridad", href: "/seguridad" },
                { label: "Estado del sistema", href: "/estado-del-sistema" },
                { label: "Acceso clientes", href: "/login" },
              ]}
              title="Plataforma"
            />

            <FooterColumn
              links={[
                { label: "Términos de servicio", href: "/terminos" },
                { label: "Política de privacidad", href: "/privacidad" },
                { label: "Cumplimiento Meta & API", href: "/cumplimiento" },
                { label: "Eliminación de datos", href: "/eliminacion-de-datos" },
                { label: "Todas las políticas", href: "/politicas" },
              ]}
              title="Legal"
            />
          </div>

          <div className="mt-12 flex flex-col items-start justify-between gap-4 border-t border-white/10 pt-6 text-[11px] text-white/40 sm:flex-row sm:items-center">
            <p>Gestión de cobranza para empresas y BPOs en Latinoamérica.</p>
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
              <span>Cloud API oficial</span>
              <span>Conexión OAuth</span>
              <span>SSL 256-bit</span>
              <Link className="hover:text-white" href="/signup">
                Crear cuenta
              </Link>
            </div>
          </div>
        </div>
      </footer>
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
  tone: "urgent" | "promise" | "partial";
}) {
  const tones = {
    urgent: "border-amber-200 bg-amber-50 text-amber-800",
    promise: "border-emerald-200 bg-emerald-50 text-emerald-700",
    partial: "border-slate-200 bg-slate-50 text-slate-600",
  } as const;

  const labels = {
    urgent: "Prioridad alta",
    promise: "Acuerdo firmado",
    partial: "Seguimiento",
  } as const;

  return (
    <li className="flex items-center justify-between gap-3 px-4 py-3">
      <div className="min-w-0">
        <p className="truncate text-xs font-bold text-slate-900">{name}</p>
        <p className="mt-0.5 text-[10px] text-slate-500">{note}</p>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1">
        <span className="text-[11px] font-black tabular-nums text-brand-navy">
          {amount}
        </span>
        <span
          className={`rounded-full border px-2 py-0.5 text-[9px] font-bold ${tones[tone]}`}
        >
          {labels[tone]}
        </span>
      </div>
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
            ? "text-sm font-black tabular-nums text-brand-navy"
            : "text-sm font-semibold text-slate-800"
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
    <div className="md:col-span-3">
      <h3 className="text-[11px] font-bold uppercase tracking-[0.14em] text-white/50">
        {title}
      </h3>
      <ul className="mt-4 space-y-2.5 text-xs text-white/70">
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
