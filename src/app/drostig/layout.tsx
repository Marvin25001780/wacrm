import type { Metadata, Viewport } from "next";

export const metadata: Metadata = {
  title: {
    default: "Drostig — Repuestos de moto en Caracas",
    template: "%s — Drostig",
  },
  description:
    "Encuentra repuestos para tu moto por marca, modelo y año. Catálogo de tiendas de repuestos en Caracas.",
  applicationName: "Drostig",
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    title: "Drostig",
    statusBarStyle: "black-translucent",
  },
  icons: {
    icon: "/drostig-icon.svg",
    apple: "/drostig-icon.svg",
  },
  robots: {
    index: true,
    follow: true,
  },
};

export const viewport: Viewport = {
  themeColor: "#15191b",
  colorScheme: "light",
};

export default function DrostigLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return <div className="min-h-screen bg-[#f4f0e8] text-[#15191b]">{children}</div>;
}
