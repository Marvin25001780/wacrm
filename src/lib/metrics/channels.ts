// ============================================================
// Catálogo de canales de mensajería — módulo de métricas.
//
// Vive separado del agregador para que la UI (y cualquier futuro
// selector de canal) comparta una única fuente de verdad sobre qué
// canales existen, cómo se etiquetan y con qué color se pintan.
// Es código cliente-seguro: no importa nada de servidor.
// ============================================================

import type { LucideIcon } from "lucide-react";
import {
  Camera,
  Globe,
  Mail,
  MessageCircle,
  Music2,
  Send,
  Smartphone,
  ThumbsUp,
} from "lucide-react";
import type { MessageChannel } from "@/types";

export interface ChannelMeta {
  key: MessageChannel;
  label: string;
  /** Icono del canal (lucide). */
  icon: LucideIcon;
  /** Clase Tailwind de color de texto (para el icono). */
  color: string;
  /** Clase Tailwind de fondo tenue (para el contenedor del icono). */
  tint: string;
  /** Cómo se alimenta hoy este canal (se muestra cuando no hay datos). */
  hint: string;
  /** Ruta al logo oficial del canal (si existe). */
  logoSrc?: string;
}

/**
 * Orden de presentación del desglose por canal. `whatsapp` primero
 * porque es el único canal productivo hoy; el resto queda listo para
 * cuando se conecten.
 */
export const CHANNEL_CATALOG: ChannelMeta[] = [
  {
    key: "whatsapp",
    label: "WhatsApp",
    icon: MessageCircle,
    color: "text-success",
    tint: "bg-emerald-400/10",
    hint: "Meta Cloud API y Evolution",
    logoSrc: "/logos/whatsapp.svg?v=2",
  },
  {
    key: "sms",
    label: "SMS",
    icon: Smartphone,
    color: "text-info",
    tint: "bg-cyan-400/10",
    hint: "Requiere conectar SMS Gateway for Android o TextBee",
  },
  {
    key: "email",
    label: "Correo",
    icon: Mail,
    color: "text-warning",
    tint: "bg-amber-400/10",
    hint: "Bandeja entrante por correo",
  },
  {
    key: "webchat",
    label: "Webchat",
    icon: Globe,
    color: "text-primary",
    tint: "bg-violet-400/10",
    hint: "Widget del sitio web",
  },
  {
    key: "instagram",
    label: "Instagram",
    icon: Camera,
    color: "text-pink-400",
    tint: "bg-pink-400/10",
    hint: "Requiere conectar Instagram",
    logoSrc: "/logos/instagram.svg?v=2",
  },
  {
    key: "facebook",
    label: "Facebook",
    icon: ThumbsUp,
    color: "text-info",
    tint: "bg-blue-400/10",
    hint: "Requiere conectar Messenger",
    logoSrc: "/logos/facebook.svg?v=2",
  },
  {
    key: "tiktok",
    label: "TikTok",
    icon: Music2,
    color: "text-fuchsia-400",
    tint: "bg-fuchsia-400/10",
    hint: "Requiere conectar TikTok",
    logoSrc: "/logos/tiktok.svg?v=2",
  },
  {
    key: "telegram",
    label: "Telegram",
    icon: Send,
    color: "text-info",
    tint: "bg-sky-400/10",
    hint: "Requiere un bot de Telegram",
  },
];

const BY_KEY = new Map<string, ChannelMeta>(
  CHANNEL_CATALOG.map((c) => [c.key, c])
);

/** Devuelve el meta del canal o, si es desconocido, uno genérico. */
export function channelMeta(key: string): ChannelMeta {
  return (
    BY_KEY.get(key) ?? {
      key: key as MessageChannel,
      label: key,
      icon: Globe,
      color: "text-muted-foreground",
      tint: "bg-muted",
      hint: "",
    }
  );
}
