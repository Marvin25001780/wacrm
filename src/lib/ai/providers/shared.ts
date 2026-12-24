import { AiError, type ChatMessage } from '../types'

// ============================================================
// Bits shared by the OpenAI-compatible + Anthropic adapters.
// ============================================================

export interface ProviderArgs {
  apiKey: string
  model: string
  systemPrompt: string
  messages: ChatMessage[]
  timeoutMs: number
}

/** Parte de contenido compatible con Chat Completions (visión). */
export type OpenAiCompatiblePart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }

export interface OpenAiCompatibleMessage {
  role: ChatMessage['role']
  content: string | OpenAiCompatiblePart[]
}

/**
 * Traduce los turnos al formato de Chat Completions usado por OpenAI,
 * Groq y DeepSeek. Los mensajes sin imágenes siguen siendo texto plano;
 * con imágenes se arma el arreglo `text` + `image_url` con data URL.
 */
export function toOpenAiCompatibleMessages(
  messages: ChatMessage[],
): OpenAiCompatibleMessage[] {
  return mergeConsecutive(messages).map((m) => {
    const images = m.images ?? []
    if (images.length === 0) return { role: m.role, content: m.content }

    const parts: OpenAiCompatiblePart[] = []
    if (m.content.trim()) parts.push({ type: 'text', text: m.content })
    for (const img of images) {
      parts.push({
        type: 'image_url',
        image_url: { url: `data:${img.mimeType};base64,${img.dataBase64}` },
      })
    }
    return { role: m.role, content: parts }
  })
}

/** Map a fetch rejection (timeout / DNS / offline) to a typed AiError. */
export function toNetworkError(err: unknown): AiError {
  if (err instanceof DOMException && err.name === 'TimeoutError') {
    return new AiError('The AI provider took too long to respond.', {
      code: 'timeout',
      status: 504,
    })
  }
  const msg = err instanceof Error ? err.message : String(err)
  return new AiError(`Could not reach the AI provider: ${msg}`, {
    code: 'network_error',
    status: 502,
  })
}

/** Build a typed AiError from a non-2xx provider response, pulling the
 *  provider's own error message out of the JSON body when present. */
export async function providerHttpError(
  provider: string,
  res: Response,
): Promise<AiError> {
  let detail = ''
  try {
    const body = (await res.json()) as { error?: { message?: string } | string }
    detail =
      typeof body?.error === 'string'
        ? body.error
        : (body?.error?.message ?? '')
  } catch {
    // Non-JSON error body — fall back to the status line.
  }

  const { status } = res
  const code =
    status === 401 || status === 403
      ? 'invalid_key'
      : status === 429
        ? 'rate_limited'
        : 'provider_error'
  const base =
    code === 'invalid_key'
      ? `${provider} rejected the API key`
      : code === 'rate_limited'
        ? `${provider} rate limit reached`
        : `${provider} API error (${status})`

  return new AiError(detail ? `${base}: ${detail}` : base, {
    code,
    // Surface an auth failure as 401 so the settings "Test key" button
    // can show "invalid key"; everything else is an upstream 502.
    status: code === 'invalid_key' ? 401 : 502,
  })
}

/**
 * Collapse consecutive same-role turns into one (joined with blank
 * lines). Anthropic requires strictly alternating roles; merging is
 * also harmless for OpenAI and keeps the transcript compact.
 */
export function mergeConsecutive(messages: ChatMessage[]): ChatMessage[] {
  const out: ChatMessage[] = []
  for (const m of messages) {
    const last = out[out.length - 1]
    if (last && last.role === m.role) {
      last.content = `${last.content}\n\n${m.content}`
      if (m.images?.length) {
        last.images = [...(last.images ?? []), ...m.images]
      }
    } else {
      out.push({
        role: m.role,
        content: m.content,
        ...(m.images?.length ? { images: [...m.images] } : {}),
      })
    }
  }
  return out
}
