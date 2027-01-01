import { NextResponse } from "next/server";

import { requireRole, toErrorResponse } from "@/lib/auth/account";
import { loadAiConfig } from "@/lib/ai/config";
import { visionProvider } from "@/lib/collections/receipt-ocr";
import { buildConversationContext } from "@/lib/ai/context";
import { parseCopilotAnalysis, COPILOT_SYSTEM_PROMPT } from "@/lib/ai/copilot";
import { generateReply } from "@/lib/ai/generate";
import { AiError } from "@/lib/ai/types";
import { rateLimitResponse, RATE_LIMITS } from "@/lib/rate-limit";
import { checkDistributedRateLimit } from "@/lib/rate-limit-distributed";

/**
 * POST /api/ai/copilot  (agent+)
 *
 * Body: { conversation_id }
 * Returns: { analysis } — resumen, sentimiento, intención, siguiente
 * acción y respuestas sugeridas para el hilo.
 *
 * Read-only: no envía ni guarda nada. El agente decide qué usar.
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole("agent");

    const userLimit = await checkDistributedRateLimit(`ai-copilot:${userId}`, RATE_LIMITS.aiDraft);
    if (!userLimit.success) return rateLimitResponse(userLimit);
    const accountLimit = await checkDistributedRateLimit(
      `ai-copilot-acct:${accountId}`,
      RATE_LIMITS.aiDraftAccount,
    );
    if (!accountLimit.success) return rateLimitResponse(accountLimit);

    const body = await request.json().catch(() => null);
    const conversationId =
      body && typeof body.conversation_id === "string" ? body.conversation_id : "";
    if (!conversationId) {
      return NextResponse.json(
        { error: "conversation_id is required" },
        { status: 400 },
      );
    }

    const { data: conversation, error: convErr } = await supabase
      .from("conversations")
      .select("id")
      .eq("id", conversationId)
      .maybeSingle();
    if (convErr) {
      console.error("[ai/copilot] conversation lookup error:", convErr);
      return NextResponse.json(
        { error: "No se pudo cargar la conversación." },
        { status: 500 },
      );
    }
    if (!conversation) {
      return NextResponse.json(
        { error: "Conversación no encontrada." },
        { status: 404 },
      );
    }

    const config = await loadAiConfig(supabase, accountId).catch((err) => {
      console.error("[ai/copilot] loadAiConfig error:", err);
      throw new AiError("Stored API key could not be decrypted.", {
        code: "key_decrypt_failed",
        status: 400,
      });
    });
    if (!config) {
      return NextResponse.json(
        {
          error:
            "El asistente de IA no está configurado. Actívalo en Configuración → Asistente de IA.",
          code: "ai_not_configured",
        },
        { status: 400 },
      );
    }

    const messages = await buildConversationContext(supabase, conversationId, undefined, {
      includeImages: Boolean(visionProvider(config.provider)),
    });
    if (messages.length === 0) {
      return NextResponse.json(
        {
          error: "Aún no hay mensajes para analizar.",
          code: "no_messages",
        },
        { status: 400 },
      );
    }

    // El prompt del negocio aporta tono y datos; el del copiloto manda
    // sobre la forma de salida (JSON estricto).
    const businessPrompt = config.systemPrompt?.trim();
    const systemPrompt = businessPrompt
      ? `Contexto y tono del negocio:\n${businessPrompt}\n\n${COPILOT_SYSTEM_PROMPT}`
      : COPILOT_SYSTEM_PROMPT;

    const { text } = await generateReply({ config, systemPrompt, messages });
    const analysis = parseCopilotAnalysis(text);
    if (!analysis) {
      return NextResponse.json(
        {
          error:
            "El copiloto devolvió una respuesta que no se pudo interpretar. Intenta de nuevo.",
          code: "invalid_response",
        },
        { status: 502 },
      );
    }

    return NextResponse.json({ analysis });
  } catch (err) {
    if (err instanceof AiError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.status },
      );
    }
    return toErrorResponse(err);
  }
}
