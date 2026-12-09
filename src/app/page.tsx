import type { Metadata } from "next";
import { Newsreader } from "next/font/google";

import { Landing } from "@/components/marketing/landing";

const editorial = Newsreader({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  style: ["normal", "italic"],
  variable: "--font-newsreader",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Nexus BPO — Software de cobranza omnicanal",
  description:
    "Nexus BPO: cartera priorizada, acuerdos de pago firmados en el portal del deudor, agenda de llamadas y conciliación con tasa registrada. Dos años en el mercado venezolano.",
  keywords: [
    "software de cobranza",
    "gestión de cartera",
    "cartera vencida",
    "promesas de pago",
    "portal del deudor",
    "CRM de cobranza",
    "cobranza omnicanal",
    "Venezuela",
  ],
  openGraph: {
    title: "Nexus BPO — Cobranza ordenada, cartera bajo control",
    description:
      "Cartera, conversaciones, acuerdos de pago y agenda de llamadas en una sola operación. Con portal del deudor y evidencia de cada acuerdo. Caracas, Venezuela.",
    type: "website",
    locale: "es_VE",
  },
};

export default function LandingPage() {
  return (
    <div className={`${editorial.variable} font-sans`}>
      <Landing />
    </div>
  );
}
