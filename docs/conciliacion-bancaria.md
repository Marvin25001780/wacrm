# Conciliación bancaria (bloque 139)

> Importa el estado de cuenta del banco, cruza cada movimiento con los
> comprobantes pendientes y aprueba en lote solo los que coinciden.

## Qué problema resuelve

Hasta el bloque 138 el administrador revisaba los comprobantes uno por
uno en `/cobranza/comprobantes`. Con un estado de cuenta en la mano, eso
significa abrir el banco, buscar la referencia, volver al CRM y aprobar.
La conciliación hace ese cruce por él y deja aparte lo dudoso.

## Cómo funciona

1. **Importar** (`/cobranza/conciliacion`): se sube un CSV o Excel del
   banco. Se detectan solas las columnas de fecha, monto, referencia,
   moneda y descripción, con alias en español e inglés
   (`Fecha`, `Fecha valor`, `Crédito`, `Abono`, `Monto`, `Referencia`,
   `Nro referencia`, `Concepto`, `Descripción`…).
2. **Normalizar**: la fecha acepta `AAAA-MM-DD`, `DD/MM/AAAA` y
   `AAAA/MM/DD`; el monto acepta `1.234,56` y `1,234.56`. La referencia
   se compara sin guiones, espacios ni mayúsculas (`001-234` =
   `001234`).
3. **Cruzar**: un movimiento solo queda **Por aprobar** (`matched`) si
   existe **un único** comprobante pendiente con la misma referencia
   normalizada, el mismo monto (±1 centavo) y una fecha a menos de
   **7 días**. Si hay varios → **Ambiguo**; si el pago ya estaba
   aprobado → **Duplicado**; si no hay referencia → **Sin conciliar**.
4. **Aprobar**: en lote, seleccionados o todos los conciliados. Cada
   aprobación llama a `collection_receipt_review`, la misma función de
   la bandeja de comprobantes, así que el pago entra a las cuotas
   abiertas por los triggers existentes. La UI nunca calcula saldos.

Nada se aprueba automáticamente al importar.

## Reglas de negocio

| Regla | Motivo |
|---|---|
| Se cruzan movimientos en **USD** y en **bolívares** | El comprobante se guarda en USD; un movimiento en VES se convierte con la tasa del negocio para la fecha del movimiento (141). Sin tasa, la fila se omite y se avisa: nunca se inventa. |
| Los **débitos** (monto ≤ 0) se descartan | Un estado de cuenta mezcla cargos y abonos. |
| Reimportar el mismo archivo **no duplica** | Huella SHA-256 de banco + fecha + referencia + monto (o descripción si no hay referencia) con índice único por cuenta; la moneda se añade solo cuando no es USD para no invalidar huellas anteriores. |
| Ventana de **7 días** entre la fecha reportada y la del banco | Cubre fines de semana y desfases de abono sin cruzar pagos de otro mes. |
| Si un movimiento falla al aprobar, se marca **Error** con el motivo | El resto del lote continúa; el admin ve qué corregir. |

## Base de datos

Migración `139_collection_bank_reconciliation.sql`:

- `collection_bank_statements` — una fila por archivo importado
  (`bank`, `file_name`, `row_count`, `matched_count`, `skipped_count`).
- `collection_bank_movements` — un movimiento por fila válida, con
  `status` (`pending`, `matched`, `ambiguous`, `duplicate`, `approved`,
  `ignored`, `error`), `receipt_id`, `matched_receipt_ids`, `note`,
  `fingerprint` y el `raw` original. En VES guarda además
  `amount_original`, `exchange_rate` y `rate_date`; `amount` sigue
  siendo el equivalente en USD que se cruza y se aprueba.
- RLS: lectura para cualquier miembro; escritura solo admin.
- Sin políticas para `anon`: el deudor nunca ve el estado de cuenta.

## API

| Método | Ruta | Uso |
|---|---|---|
| `GET` | `/api/cobranza/conciliacion?status=` | Movimientos, importaciones recientes y conteos por estado. |
| `POST` | `/api/cobranza/conciliacion/import` | `multipart/form-data` con `file` y `bank`. Devuelve importados, conciliados, omitidos y `skipped_no_rate` (filas en VES sin tasa). |
| `POST` | `/api/cobranza/conciliacion/approve` | `{ movement_ids: [...] }` o `{ all: true }`. Devuelve aprobados y errores. |

Si falta la migración, las rutas responden `409` con
`migration: "139"` y la página muestra el aviso en vez de fallar.

## Pruebas

`src/lib/collections/bank-reconciliation.test.ts` cubre normalización de
referencia, montos venezolanos e internacionales, fechas en tres
formatos, detección de columnas, descarte de débitos y filas inválidas,
coincidencia única, ambigua, duplicada, fuera de ventana y sin
referencia, además de la estabilidad de la huella.

## Pendiente (no comprometido)

- Conciliación de estados de cuenta sin columna de moneda: hoy se
  asumen dólares, así que un archivo en bolívares sin esa columna hay
  que marcarlo a mano antes de importar.
- Reglas por banco (algunos exportan columnas distintas cada mes).
- Adjuntar el archivo original al historial de la importación.
