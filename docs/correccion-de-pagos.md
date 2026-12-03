# Corrección de pagos y comprobantes (bloque 142)

## Qué problema resuelve

Un pago aplicado a la cuota equivocada, por el monto equivocado o con una
tasa equivocada no tenía vuelta atrás. La bandeja de comprobantes avisaba
“esta acción no se puede deshacer” y la ficha del deudor solo mostraba el
historial. En una cartera en dólares que ahora cobra en bolívares (141), una
tasa mal elegida dejaba el saldo descuadrado para siempre.

Este bloque agrega dos anulaciones con motivo obligatorio y una bitácora que
sobrevive al borrado.

## Reglas

- **Solo admin/owner**. Un gestor puede registrar pagos, pero no anularlos.
- **Motivo obligatorio** de 5 a 300 caracteres. Se guarda con la anulación.
- **Un pago suelto** (manual o importado) se borra; los triggers existentes
  recalculan la cuota, el crédito y las PTP. Antes de borrarlo se guarda un
  snapshot en `collection_money_corrections`.
- **Un pago que vino de un comprobante** no se anula suelto. Se anula el
  comprobante completo para que el monto, la tasa y las cuotas sigan
  cuadrando.
- **Un comprobante aprobado** pasa a `voided` (no se borra), se revierten
  todos sus pagos y queda el motivo. Un comprobante pendiente no se anula:
  se rechaza.
- **Un comprobante se puede reenviar** después de anulado: la referencia deja
  de estar bloqueada, el enlace del deudor se reactiva si sigue vigente y el
  deudor volvió a deber, y el movimiento bancario conciliado vuelve a la
  bandeja para cruzarlo con el reenvío.
- **Un comprobante en bolívares no se edita** en monto ni fecha al aprobarlo.
  El equivalente en USD y la tasa los calculó el servidor. Si están mal, se
  rechaza y se pide un reenvío.

## Qué guarda la bitácora

`collection_money_corrections` guarda, por cada anulación:

| Campo | Contenido |
|---|---|
| `kind` | `payment` o `receipt` |
| `payment_id` / `receipt_id` | Identificador del registro anulado (sin FK: el pago se borra) |
| `amount_usd` | Monto revertido en dólares |
| `currency` / `amount_original` / `exchange_rate` | Moneda original y tasa, cuando aplica |
| `reason` | Motivo escrito por el admin |
| `snapshot` | Copia JSON del pago o del comprobante con sus pagos |
| `voided_by` / `created_at` | Quién y cuándo |

La tabla solo es legible por admin. No tiene políticas de escritura: solo
escriben las funciones `SECURITY DEFINER`.

## Base de datos (migración 142)

- `collection_payments.receipt_id`: vínculo real pago → comprobante. Se
  rellenó desde el formato histórico `notes = 'Comprobante <uuid>'` y se
  escribe en cada aprobación nueva.
- `collection_receipts`: estado `voided`, `void_reason`, `voided_by`,
  `voided_at`.
- `collection_receipt_review`: redefinida para guardar `receipt_id`.
- `collection_payment_void(p_payment_id, p_reason)`: anula un pago suelto.
- `collection_receipt_void(p_receipt_id, p_reason)`: anula un comprobante
  aprobado y revierte sus pagos.

## Interfaz

- **Ficha del deudor → Historial de pagos**: botón “Anular” por pago (solo
  admin). Si el pago vino de un comprobante, muestra “Comprobante” y explica
  que se anula desde la bandeja.
- **Comprobantes → Aprobados**: botón “Anular” con diálogo de motivo. La
  pestaña “Anulados” conserva el comprobante, su motivo y la fecha.
- **Revisión de un comprobante en Bs**: el monto en USD y la fecha quedan
  bloqueados; se pueden corregir referencia y banco.

## API

| Ruta | Acción |
|---|---|
| `POST /api/cobranza/payments/[id]/void` | Anula un pago suelto |
| `POST /api/cobranza/comprobantes/[id]/void` | Anula un comprobante aprobado |

Ambas reciben `{ "reason": "..." }`, exigen rol admin y devuelven `409` con
`migration: "142"` si la migración no está aplicada.

## Pruebas

- `src/lib/collections/corrections.test.ts`: motivo mínimo, compactado y
  límite; detección del comprobante de origen por `receipt_id` y por el
  formato histórico de `notes`.
- `tsc` y ESLint limpios.

## Despliegue

1. Ejecutar `PROD_UPDATE_142.sql` en Supabase (producción).
2. Recargar con **Ctrl + Shift + R**.
3. Probar: registrar un pago manual → anularlo con motivo → verificar que la
   cuota vuelve a su saldo. Aprobar un comprobante → anularlo → verificar que
   los pagos desaparecen y la cuota vuelve a estar abierta.

La 142 depende de la 135 (comprobantes) y de la 139/141 solo para los campos
de moneda. Si la 139 no está aplicada, la parte de conciliación no se toca.
