// ============================================================
// Copiloto de IA del inbox (bloque 137).
//
// El agente ya podía pedir un borrador de respuesta. El copiloto
// devuelve, en una sola llamada, lo que un supervisor le diría al
// oído: resumen del hilo, sentimiento del cliente, intención, siguiente
// acción y respuestas listas para usar.
//
// Sin I/O ni SDK: el parseo se prueba con cadenas, como `ai-qa.ts`.
// El JSON del modelo es entrada no confiable: se acota y se normaliza.
// ============================================================

export type CopilotSentiment = "positive" | "neutral" | "negative" | "mixed";

export interface CopilotAnalysis {
  /** Resumen breve del hilo. Puede venir vacío si el modelo no lo dio. */
  summary: string;
  sentiment: CopilotSentiment;
  /** Qué quiere el cliente, en una frase. */
  intent: string | null;
  /** Qué debería hacer el agente ahora. */
  nextAction: string | null;
  /** Respuestas listas para editar y enviar. */
  suggestions: string[];
  /** La respuesta más recomendada (normalmente la primera sugerencia). */
  draft: string | null;
  /** Riesgos detectados: promesas, datos faltantes, enojo, etc. */
  risks: string[];
}

export const COPILOT_SYSTEM_PROMPT = [
  "Eres el copiloto de un agente de un contact center. Analizas el hilo y le das apoyo para responder mejor, sin hablarle al cliente.",
  "Los mensajes con rol 'user' son del cliente; los de rol 'assistant' son del negocio o del agente.",
  "Usa SOLO lo que aparece en la conversación. No inventes datos, montos, fechas, nombres ni promesas.",
  "Si falta un dato para resolver, dilo en next_action y no lo inventes en las sugerencias.",
  "Devuelve únicamente JSON válido, sin Markdown ni texto extra, con esta forma exacta:",
  '{"summary":"resumen de 1 a 3 frases","sentiment":"positive|neutral|negative|mixed","intent":"qué quiere el cliente","next_action":"qué debe hacer el agente ahora","suggestions":["respuesta 1","respuesta 2","respuesta 3"],"draft":"la respuesta más recomendada","risks":["riesgo 1"]}',
  "Reglas:",
  "- sentiment: positive si el cliente está satisfecho o agradecido; negative si está molesto, frustrado o amenaza con irse; mixed si hay ambas señales; neutral si no hay señal clara.",
  "- suggestions: entre 2 y 3 respuestas breves, en el idioma del cliente, listas para enviar. Sin markdown, sin comillas decorativas, sin firmas.",
  "- draft: exactamente una de las sugerencias, la que más conviene enviar ahora.",
  "- next_action: una acción concreta y verificable para el agente (pedir la referencia, confirmar la cuota, escalar a un supervisor...).",
  "- risks: hasta 2 riesgos reales del hilo. Si no hay ninguno, deja el arreglo vacío.",
].join("\n");

function readText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim().replace(/[ \t]{2,}/g, " ");
  if (!text) return null;
  return text.slice(0, max);
}

function readList(value: unknown, maxItems: number, maxChars: number): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    const text = readText(item, maxChars);
    if (!text) continue;
    if (out.includes(text)) continue;
    out.push(text);
    if (out.length >= maxItems) break;
  }
  return out;
}

function readSentiment(value: unknown): CopilotSentiment {
  if (typeof value !== "string") return "neutral";
  const cleaned = value.trim().toLowerCase();

  if (
    ["positive", "positivo", "positiva", "satisfecho", "satisfecha", "contento", "contenta"].includes(
      cleaned,
    )
  ) {
    return "positive";
  }
  if (
    ["negative", "negativo", "negativa", "molesto", "molesta", "enojado", "enojada", "frustrado", "frustrada"].includes(
      cleaned,
    )
  ) {
    return "negative";
  }
  if (["mixed", "mixto", "mixta", "ambivalente"].includes(cleaned)) {
    return "mixed";
  }
  return "neutral";
}

/**
 * Extrae el análisis del texto del modelo. Acepta cercas de código y
 * texto alrededor; devuelve `null` si no hay un objeto útil.
 */
export function parseCopilotAnalysis(raw: string): CopilotAnalysis | null {
  let text = raw.trim();
  text = text.replace(/^```[a-zA-Z]*\s*\n?/, "").replace(/\n?```$/, "");

  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;

  const body = parsed as Record<string, unknown>;
  const summary =
    readText(body.summary ?? body.resumen, 1200) ??
    "";
  const suggestions = readList(body.suggestions ?? body.sugerencias, 3, 600);
  const draft =
    readText(body.draft ?? body.borrador, 1200) ?? suggestions[0] ?? null;

  // Un objeto sin resumen ni respuestas no le sirve al agente.
  if (!summary && !draft && suggestions.length === 0) return null;

  return {
    summary,
    sentiment: readSentiment(body.sentiment ?? body.sentimiento),
    intent: readText(body.intent ?? body.intencion ?? body.intención, 300),
    nextAction: readText(
      body.next_action ?? body.nextAction ?? body.siguiente_paso,
      400,
    ),
    suggestions,
    draft,
    risks: readList(body.risks ?? body.riesgos, 2, 300),
  };
}

export function copilotSentimentLabel(sentiment: CopilotSentiment): string {
  switch (sentiment) {
    case "positive":
      return "Cliente positivo";
    case "negative":
      return "Cliente molesto";
    case "mixed":
      return "Señales mixtas";
    default:
      return "Neutral";
  }
}
