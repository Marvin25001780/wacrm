# Contacto con deudores — analítica de cobranza

## Qué resuelve

Analítica general cuenta la bandeja completa. Cobranza necesita lo mismo,
pero solo de los deudores de la cartera: cuántas conversaciones hay, cuántos
mensajes se envían y se reciben, y a qué horas responden.

La sección **Cobranza → Analítica → Contacto con deudores** muestra, para los
últimos 30 días:

- Conversaciones activas con deudores (con al menos un mensaje en el período).
- Conversaciones nuevas de deudores.
- Mensajes enviados y recibidos.
- Volumen diario enviados vs recibidos.
- Horas pico de entrantes y salientes (matriz 7×24, hora local).

No hay datos inventados: si no hay coincidencias, se muestra el estado vacío
con la explicación.

## Cómo se vincula una conversación con un deudor

1. `collection_debtors.contact_id`, cuando la ficha ya está enlazada (la
   consola lo guarda al abrir WhatsApp, ver `whatsapp-cobranza.md`).
2. El teléfono: se comparan los **últimos 10 dígitos**.

```
"+58 414-123 45 67" → 4141234567
"04141234567"       → 4141234567
"4141234567"        → 4141234567
```

Es la misma tolerancia del RPC `collection_whatsapp_target` (bloque 127), que
compara `contacts.phone_normalized` y cae a los últimos 10 dígitos. El
importador no crea contactos, así que la vía normal es el teléfono.

## Implementación

| Pieza | Para qué |
|---|---|
| `src/lib/collections/debtor-conversations.ts` | `phoneKey`, índice de teléfonos/contactos y filtro de conversaciones. Funciones puras con pruebas. |
| `src/components/collections/debtor-conversations.tsx` | Carga y pinta la sección. |
| `src/lib/metrics/conversations.ts` | Agregación reutilizada de Analítica general (sin duplicarla). |

La carga es independiente del resto de la página: si la cartera tiene miles de
filas, el aging y los acuerdos se pintan sin esperar este bloque.

## Límites conocidos

- Período fijo de 30 días, igual que el resto de la analítica de cobranza.
- Conversaciones y mensajes se leen con tope de 20.000 filas (el mismo tope de
  Analítica general). Un negocio que supere ese volumen en 30 días vería
  cifras truncadas.
- Solo cuenta canales que pasan por la bandeja (WhatsApp, SMS, correo, etc.).
  Las llamadas tienen su propio bloque: *Contactabilidad por hora*.
- La sección aparece cuando la cuenta tiene cartera; si no, la página muestra
  el estado vacío general.
