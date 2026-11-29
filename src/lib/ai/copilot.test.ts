import { describe, expect, it } from "vitest";

import {
  COPILOT_SYSTEM_PROMPT,
  copilotSentimentLabel,
  parseCopilotAnalysis,
} from "./copilot";

describe("parseCopilotAnalysis", () => {
  it("lee el JSON aunque venga dentro de un bloque markdown", () => {
    const result = parseCopilotAnalysis(
      '```json\n{"summary":"El cliente pregunta por su cuota.","sentiment":"negative","intent":"Saber cuánto debe","next_action":"Confirmar el saldo y ofrecer el enlace","suggestions":["Te comparto tu saldo actualizado.","Puedo enviarte el enlace de pago."],"draft":"Te comparto tu saldo actualizado.","risks":["Cliente molesto por demora"]}\n```',
    );

    expect(result).not.toBeNull();
    expect(result?.summary).toBe("El cliente pregunta por su cuota.");
    expect(result?.sentiment).toBe("negative");
    expect(result?.intent).toBe("Saber cuánto debe");
    expect(result?.nextAction).toBe("Confirmar el saldo y ofrecer el enlace");
    expect(result?.suggestions).toHaveLength(2);
    expect(result?.draft).toBe("Te comparto tu saldo actualizado.");
    expect(result?.risks).toEqual(["Cliente molesto por demora"]);
  });

  it("acepta las claves en español", () => {
    const result = parseCopilotAnalysis(
      '{"resumen":"Quiere pagar.","sentimiento":"positivo","intencion":"Pagar hoy","siguiente_paso":"Enviar el enlace","sugerencias":["Aquí tienes el enlace."],"borrador":"Aquí tienes el enlace.","riesgos":[]}',
    );

    expect(result?.sentiment).toBe("positive");
    expect(result?.intent).toBe("Pagar hoy");
    expect(result?.nextAction).toBe("Enviar el enlace");
    expect(result?.suggestions).toEqual(["Aquí tienes el enlace."]);
  });

  it("normaliza el sentimiento desconocido a neutral", () => {
    expect(
      parseCopilotAnalysis('{"summary":"Hola","sentiment":"confundido"}')
        ?.sentiment,
    ).toBe("neutral");
    expect(
      parseCopilotAnalysis('{"summary":"Hola","sentiment":"mixto"}')?.sentiment,
    ).toBe("mixed");
  });

  it("usa la primera sugerencia como borrador si falta draft", () => {
    const result = parseCopilotAnalysis(
      '{"summary":"Hola","suggestions":["Primera","Segunda"]}',
    );
    expect(result?.draft).toBe("Primera");
  });

  it("recorta a 3 sugerencias y 2 riesgos, sin duplicados", () => {
    const result = parseCopilotAnalysis(
      JSON.stringify({
        summary: "Hola",
        suggestions: ["Uno", "Dos", "Dos", "Tres", "Cuatro"],
        risks: ["A", "B", "C"],
      }),
    );

    expect(result?.suggestions).toEqual(["Uno", "Dos", "Tres"]);
    expect(result?.risks).toEqual(["A", "B"]);
  });

  it("recorta textos largos", () => {
    const result = parseCopilotAnalysis(
      JSON.stringify({ summary: "x".repeat(5000), suggestions: ["y".repeat(2000)] }),
    );
    expect(result?.summary).toHaveLength(1200);
    expect(result?.suggestions[0]).toHaveLength(600);
  });

  it("devuelve null si no hay resumen ni respuestas", () => {
    expect(parseCopilotAnalysis('{"sentiment":"neutral"}')).toBeNull();
    expect(parseCopilotAnalysis("no pude analizar")).toBeNull();
    expect(parseCopilotAnalysis('{"summary":')).toBeNull();
  });
});

describe("copilotSentimentLabel", () => {
  it("traduce cada sentimiento", () => {
    expect(copilotSentimentLabel("positive")).toBe("Cliente positivo");
    expect(copilotSentimentLabel("negative")).toBe("Cliente molesto");
    expect(copilotSentimentLabel("mixed")).toBe("Señales mixtas");
    expect(copilotSentimentLabel("neutral")).toBe("Neutral");
  });
});

describe("COPILOT_SYSTEM_PROMPT", () => {
  it("exige JSON y prohíbe inventar datos", () => {
    expect(COPILOT_SYSTEM_PROMPT).toContain("JSON válido");
    expect(COPILOT_SYSTEM_PROMPT).toContain("No inventes datos");
    expect(COPILOT_SYSTEM_PROMPT).toContain("suggestions");
    expect(COPILOT_SYSTEM_PROMPT).toContain("next_action");
  });
});
