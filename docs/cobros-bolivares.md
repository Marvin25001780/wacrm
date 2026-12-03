# Cobros en bolívares (bloque 141)

> La cartera se lleva en dólares, pero en Venezuela la mayoría de los
> pagos llega en bolívares. Este bloque registra el monto real en Bs, la
> tasa aplicada y su fecha, y aplica a la cartera el equivalente en USD.

## Qué problema resuelve

Hasta el bloque 140, un comprobante en bolívares se descartaba de la
captura automática (`currency_not_usd`) y quedaba para que un humano lo
transcribiera a dólares con una calculadora. Eso producía dos errores:
montos mal convertidos y comprobantes sin rastro de la tasa usada.

Ahora el deudor reporta en su moneda y el servidor convierte con la tasa
del negocio. La cartera, los saldos y los reportes siguen en USD: no se
mezclan monedas en la misma columna.

## Reglas

| Regla | Motivo |
|---|---|
| `collection_receipts.amount` y `collection_payments.amount` siguen siendo **USD** | Toda la cartera, los triggers y los reportes suman una sola moneda. |
| La moneda original vive en `currency`, `amount_original`, `exchange_rate`, `rate_date` y `rate_source` | Permite auditar qué pagó el deudor y con qué tasa se convirtió. |
| La tasa la pone el **servidor**, nunca el navegador | Un deudor no puede elegir una tasa conveniente. |
| Sin tasa no hay conversión | Se rechaza con un mensaje claro; no se inventa un monto en dólares. |
| La tasa sale de `exchange_rates` | Es la misma que el POS muestra y actualiza (BCV o manual). |
| Se usa la última tasa con fecha ≤ la fecha del pago | Los bancos no publican sábados ni domingos; se usa la del viernes. |

## Cómo se elige la tasa

`collection_rate_for(account_id, date)` devuelve la última tasa con
`rate_date <= date`. Si no existe ninguna anterior, devuelve la más
reciente registrada junto con su fecha, para que la interfaz muestre la
fecha real y no la del pago. La UI (`pickExchangeRate`) aplica la misma
regla para la conciliación.

Fuentes posibles: `bcv` y `manual`, tal como las guarda el POS.

## Entradas

| Canal | Qué pasa |
|---|---|
| Enlace público `/pagar/[token]` | El deudor elige USD o Bolívares. La página muestra el equivalente y la tasa con fuente y fecha. |
| OCR de comprobantes (136) | Si la imagen dice Bs, se registra en VES y se convierte con la tasa del negocio. |
| Acción `register_receipt` del agente | El prompt acepta `"currency": "VES"`; el monto es el que dijo el deudor en bolívares. |
| Conciliación bancaria (139) | Los movimientos en VES del estado de cuenta se convierten para cruzarlos contra el comprobante en USD. |

En los cuatro casos el resultado es un comprobante **pendiente**. Nada se
aprueba automáticamente.

## Conciliación en bolívares

El importador acepta estados de cuenta con columna de moneda. Para cada
fila en VES:

1. Busca la tasa de la fecha del movimiento.
2. Guarda `amount` (USD), `amount_original` (Bs), `exchange_rate` y
   `rate_date`.
3. Cruza por referencia normalizada + monto USD (±1 centavo) + ventana
   de 7 días, igual que un movimiento en dólares.

Si una fila en VES no tiene tasa para su fecha, se **omite** y la
respuesta incluye `skipped_no_rate`; la pantalla avisa cuántas fueron.
Cargar la tasa y reimportar el mismo archivo no duplica lo ya importado
(la huella incluye la moneda cuando no es USD).

## Base de datos

Migración `141_collection_receipts_ves.sql`:

- `collection_receipts`: `currency` (`USD`/`VES`), `amount_original`,
  `exchange_rate`, `rate_date`, `rate_source`. Restricción: un
  comprobante en VES debe traer monto original y tasa positivos.
- `collection_bank_movements`: `amount_original`, `exchange_rate`,
  `rate_date`.
- `collection_rate_for(uuid, date)`: selección de tasa.
- `collection_payment_link_public`, `collection_receipt_submit` y
  `collection_receipt_capture`: versiones con moneda. El enlace público
  devuelve la tasa vigente; las dos últimas convierten en el servidor.

## Seguridad

- El token del enlace sigue identificando al deudor; la moneda no cambia
  ese contrato.
- `collection_rate_for` es `SECURITY DEFINER` y no se expone a `anon` ni
  a `authenticated`: solo la llaman las funciones públicas del cobro.
- Un monto en VES se valida contra el saldo **después** de convertirlo a
  USD, así que no se puede abonar de más por redondear la tasa.
- Si la tasa aplicada fue la equivocada, el admin puede anular el comprobante
  aprobado con motivo (bloque 142): se revierten sus pagos y queda el rastro.
  El monto en USD y la fecha de un comprobante en Bs no se editan a mano.

## Pruebas

- `src/lib/collections/exchange.test.ts`: selección de tasa por fecha,
  formato, etiquetas de monto y conversión.
- `src/lib/collections/receipt-ocr.test.ts`: un comprobante en Bs ya se
  captura.
- `src/lib/collections/bank-reconciliation.test.ts`: la huella separa
  VES de USD sin invalidar las huellas históricas en dólares.

## Pendiente (no comprometido)

- Sincronización automática de la tasa BCV: hoy depende de la carga del
  POS. Si el negocio no carga la tasa, el cobro en Bs se bloquea con un
  mensaje claro.
- IGTF y otras retenciones sobre pagos en divisas: no forman parte de la
  cartera y no se calculan aquí.
- Conciliación de archivos sin columna de moneda: se asumen dólares; un
  estado de cuenta en Bs sin esa columna debe marcarse antes de importar.
