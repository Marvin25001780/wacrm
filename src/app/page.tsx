import type { Metadata } from "next";
import { Poppins } from "next/font/google";

import { Landing } from "@/components/marketing/landing";

const poppins = Poppins({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  display: "swap",
});

export const metadata: Metadata = {
  title: "Nexus CRM — Software de cobranza omnicanal",
  description:
    "Cartera priorizada, acuerdos de pago firmados en el portal del deudor, agenda de llamadas y conciliación con tasa registrada. Una operación de cobranza completa.",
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
    title: "Nexus CRM — Cobranza ordenada, cartera bajo control",
    description:
      "Cartera, conversaciones, acuerdos de pago y agenda de llamadas en una sola operación. Con portal del deudor y evidencia de cada acuerdo.",
    type: "website",
    locale: "es_VE",
  },
};

export default function LandingPage() {
  return (
    <div className={poppins.className}>
      <Landing />
    </div>
  );
}
