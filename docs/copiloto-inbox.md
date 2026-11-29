# Copiloto de IA en el inbox

> Bloque 137. El agente ya podía pedir un borrador de respuesta. El copiloto
> analiza el hilo completo y le da, en una sola vista: resumen, sentimiento del
> cliente, qué quiere, qué hacer ahora y 2–3 respuestas listas para editar.

## Qué resuelve

| Antes | Ahora |
|---|---|
| El botón de IA solo rellenaba un borrador. | El agente ve el contexto y elige entre varias respuestas. |
| Detectar un cliente molesto dependía del ojo del agente. | El copiloto marca sentimiento positivo, neutral, negativo o mixto. |
| El agente tenía que releer todo el hilo al retomarlo. | Un resumen de 1–3 frases y la intención del cliente. |
| No había un “siguiente paso” claro. | Una acción concreta y verificable para el agente. |
| Riesgos (promesas, datos faltantes) pasaban desapercibidos. | Hasta dos alertas visibles antes de responder. |

## Cómo se usa

1. Abrir una conversación en el **Inbox**.
2. Pulsar el botón **Sparkles** junto al cuadro de texto.
3. El copiloto analiza el hilo y abre un panel sobre el compositor.
4. Pulsar **Usar** en la respuesta que convenga: se copia al cuadro de texto.
5. Revisar, editar y enviar. Nada se envía solo.
6. **Refresh** vuelve a analizar; **X** cierra el panel.

El panel muestra:

- **Resumen** del hilo.
- **Sentimiento**: cliente positivo, neutral, molesto o señales mixtas.
- **Qué quiere** (intención).
- **Siguiente paso** recomendado.
- **Atención**: riesgos detectados.
- **Respuestas sugeridas**, con la más recomendada resaltada.

## Cómo funciona

- `POST /api/ai/copilot` recibe `{ conversation_id }`.
- Carga el proveedor de IA del negocio (el mismo de Ajustes → Asistente de IA).
- Construye el contexto con los mensajes recientes y pide un JSON estricto.
- `parseCopilotAnalysis` valida y acota la respuesta: descarta datos vacíos,
  limita a 3 sugerencias y 2 riesgos, y normaliza el sentimiento.
- Si el modelo devuelve algo inutilizable, la API responde `invalid_response`
  y el agente ve un aviso con **Reintentar**.
- Es **read-only**: no escribe en la base, no envía mensajes y no modifica el
  hilo.

## Reglas

- Usa solo lo que aparece en la conversación. No inventa montos, fechas,
  nombres ni promesas.
- Las sugerencias salen en el idioma del cliente.
- El agente siempre revisa antes de enviar.
- Si no hay mensajes en el hilo, la API responde `no_messages`.
- Si no hay proveedor configurado, responde `ai_not_configured` con un enlace
  mental a la configuración.
- Límite de uso: el mismo del borrador de IA (20 por minuto por usuario y 60
  por minuto por negocio), para no quemar la clave compartida.

## Requisitos

- Proveedor de IA configurado en **Ajustes → Asistente de IA**.
- Ninguna migración: reutiliza las tablas y el cifrado existentes.

## Límites conocidos

- El análisis no se guarda: vive en el compositor de esa conversación. Al
  recargar se pide de nuevo.
- El sentimiento es del hilo reciente que entra en el contexto, no de toda la
  historia del contacto.
- No reemplaza la evaluación de calidad de llamadas (`ai-qa.ts`); es apoyo en
  vivo para el agente de mensajería.
- El costo corre por la clave del negocio: cada análisis es una llamada al
  proveedor.
