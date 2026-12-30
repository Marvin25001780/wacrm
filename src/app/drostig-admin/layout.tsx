import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Drostig · Panel Admin",
  robots: {
    index: false,
    follow: false,
    nocache: true,
    googleBot: {
      index: false,
      follow: false,
      noimageindex: true,
    },
  },
};

export default function DrostigAdminLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return children;
}
