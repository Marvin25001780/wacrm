// ============================================================
// Shared types for the AI reply assistant (bring-your-own-key).
//
// One small provider-agnostic surface so the inbox draft route and the
// inbound auto-reply bot both talk to `generateReply` without caring
// whether the account is on OpenAI or Anthropic.
// ============================================================

import type { BusinessHours } from './business-hours'

export type AiProvider =
  | 'openai'
  | 'anthropic'
  | 'gemini'
  | 'deepseek'
  | 'groq'

/**
 * Account AI setup, decrypted and ready to use. Produced by
 * `loadAiConfig` — `apiKey` is the plaintext BYO provider key
 * (stored AES-256-GCM-encrypted at rest).
 */
export interface AiConfig {
  provider: AiProvider
  model: string
  apiKey: string
  systemPrompt: string | null
  isActive: boolean
  autoReplyEnabled: boolean
  autoReplyMaxPerConversation: number
  /**
   * Optional second model on the *same* provider used as an automatic
   * fallback ("IA híbrida"): if the primary model times out, is rate
   * limited, or errors upstream, the request is retried once with this
   * model before failing. Typical pairing — a large, capable model for
   * quality with a small/fast one to keep the conversation alive.
   */
  fallbackModel?: string | null
  /** Si es true, la IA solo responde dentro de `businessHours`. */
  businessHoursEnabled?: boolean
  /** Zona IANA para evaluar el horario (por defecto America/Caracas). */
  timezone?: string
  /** Horario semanal normalizado (siempre los 7 días). */
  businessHours?: BusinessHours
}

/** Imagen adjunta a un turno del chat (base64 sin prefijo `data:`). */
export interface ChatImage {
  mimeType: string
  dataBase64: string
}

/** A single conversation turn in the shape both providers accept. */
export interface ChatMessage {
  role: 'user' | 'assistant'
  content: string
  /**
   * Imágenes entrantes del cliente para modelos multimodales. Cada
   * adaptador las traduce a su formato (Gemini `inlineData`, OpenAI
   * `image_url`, Anthropic `image` base64).
   */
  images?: ChatImage[]
}

/** Outcome of a generation call. */
export interface GenerateResult {
  /** The reply text, with any handoff sentinel stripped. */
  text: string
  /** True when the model asked to hand off to a human (auto-reply mode). */
  handoff: boolean
}

/**
 * Typed error for every AI failure mode. `status` maps cleanly to an
 * HTTP response in the draft route; `code` lets the UI/tests branch
 * (invalid_key vs rate_limited vs timeout, etc.).
 */
export class AiError extends Error {
  readonly code: string
  readonly status: number
  constructor(message: string, opts: { code?: string; status?: number } = {}) {
    super(message)
    this.name = 'AiError'
    this.code = opts.code ?? 'ai_error'
    this.status = opts.status ?? 502
  }
}
