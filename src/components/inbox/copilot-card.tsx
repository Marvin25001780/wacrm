"use client";

import {
  AlertTriangle,
  Brain,
  Check,
  Loader2,
  RefreshCw,
  Target,
  X,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  copilotSentimentLabel,
  type CopilotAnalysis,
  type CopilotSentiment,
} from "@/lib/ai/copilot";
import { cn } from "@/lib/utils";

const SENTIMENT_TONE: Record<CopilotSentiment, string> = {
  positive: "border-emerald-500/40 bg-emerald-500/10 text-emerald-300",
  neutral: "border-border bg-muted text-muted-foreground",
  negative: "border-rose-500/40 bg-rose-500/10 text-rose-300",
  mixed: "border-amber-500/40 bg-amber-500/10 text-amber-300",
};

interface CopilotCardProps {
  analysis: CopilotAnalysis;
  refreshing: boolean;
  onUse: (text: string) => void;
  onRefresh: () => void;
  onClose: () => void;
}

/**
 * Panel del copiloto sobre el compositor. No envía nada: cada
 * sugerencia solo rellena el cuadro de texto para que el agente la
 * revise y decida.
 */
export function CopilotCard({
  analysis,
  refreshing,
  onUse,
  onRefresh,
  onClose,
}: CopilotCardProps) {
  return (
    <div className="mb-2 overflow-hidden rounded-xl border border-primary/30 bg-primary/5">
      <div className="flex items-center gap-2 border-b border-primary/20 px-3 py-2">
        <Brain className="h-4 w-4 shrink-0 text-primary" />
        <p className="flex-1 text-xs font-semibold text-foreground">
          Copiloto IA
        </p>
        <span
          className={cn(
            "rounded-full border px-2 py-0.5 text-[10px] font-medium",
            SENTIMENT_TONE[analysis.sentiment],
          )}
        >
          {copilotSentimentLabel(analysis.sentiment)}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-6 w-6 p-0 text-muted-foreground hover:text-foreground"
          onClick={onRefresh}
          disabled={refreshing}
          title="Volver a analizar"
        >
          {refreshing ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <RefreshCw className="h-3.5 w-3.5" />
          )}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-6 w-6 p-0 text-muted-foreground hover:text-foreground"
          onClick={onClose}
          title="Cerrar copiloto"
        >
          <X className="h-3.5 w-3.5" />
        </Button>
      </div>

      <div className="max-h-72 space-y-3 overflow-y-auto px-3 py-3">
        {analysis.summary ? (
          <p className="text-xs leading-relaxed text-foreground">
            {analysis.summary}
          </p>
        ) : null}

        {(analysis.intent || analysis.nextAction) && (
          <div className="grid gap-2 sm:grid-cols-2">
            {analysis.intent ? (
              <div className="rounded-lg border border-border bg-card px-2.5 py-2">
                <p className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                  Qué quiere
                </p>
                <p className="mt-0.5 text-xs text-foreground">{analysis.intent}</p>
              </div>
            ) : null}
            {analysis.nextAction ? (
              <div className="rounded-lg border border-border bg-card px-2.5 py-2">
                <p className="inline-flex items-center gap-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                  <Target className="h-3 w-3" />
                  Siguiente paso
                </p>
                <p className="mt-0.5 text-xs text-foreground">
                  {analysis.nextAction}
                </p>
              </div>
            ) : null}
          </div>
        )}

        {analysis.risks.length > 0 ? (
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-2">
            <p className="inline-flex items-center gap-1 text-[10px] font-medium uppercase tracking-wide text-amber-300">
              <AlertTriangle className="h-3 w-3" />
              Atención
            </p>
            <ul className="mt-1 space-y-1">
              {analysis.risks.map((risk) => (
                <li key={risk} className="text-xs text-amber-200">
                  {risk}
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {analysis.suggestions.length > 0 ? (
          <div className="space-y-1.5">
            <p className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
              Respuestas sugeridas
            </p>
            {analysis.suggestions.map((suggestion, index) => {
              const recommended = analysis.draft === suggestion;
              return (
                <div
                  key={`${index}-${suggestion.slice(0, 24)}`}
                  className={cn(
                    "flex items-start gap-2 rounded-lg border px-2.5 py-2",
                    recommended
                      ? "border-primary/40 bg-card"
                      : "border-border bg-card/60",
                  )}
                >
                  <p className="flex-1 text-xs leading-relaxed text-foreground">
                    {suggestion}
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    variant={recommended ? "default" : "outline"}
                    className="h-7 shrink-0 px-2 text-[11px]"
                    onClick={() => onUse(suggestion)}
                  >
                    <Check className="mr-1 h-3 w-3" />
                    Usar
                  </Button>
                </div>
              );
            })}
          </div>
        ) : null}

        <p className="text-[10px] text-muted-foreground">
          El copiloto solo sugiere. Revisa y edita antes de enviar.
        </p>
      </div>
    </div>
  );
}
