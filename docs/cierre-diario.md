# Cierre diario de cobranza (bloque 143)

## Qué hace

`/cobranza/cierre` muestra el corte de un día operativo con lo que ya está
registrado en el módulo:

- Pagos aplicados en `collection_payments`.
- Comprobantes aprobados en `collection_receipts`, con su monto original en
  bolívares y la tasa aplicada.
- Comprobantes pendientes por revisar (total acumulado, no solo del día).
- Movimientos del banco de `collection_bank_movements`, separando los que
  siguen sin conciliar.

No crea un libro contable paralelo ni mueve saldos. Es una lectura.

## Día operativo

El corte usa `America/Caracas` (UTC-4 todo el año), no el reloj del
navegador:

- Pagos: se filtran por la columna `paid_at` igual al día elegido.
- Comprobantes: se filtran por `reviewed_at` dentro del rango
  `[00:00, 24:00)` de Venezuela.
- Movimientos: se filtran por `movement_date`.

Los pagos nacidos de un comprobante en bolívares ya están en USD en
`collection_payments`, así que el total aplicado los incluye por su
equivalente. La tarjeta de bolívares suma aparte el monto original en Bs y
muestra su equivalente en USD. Las dos cifras no se suman entre sí.

## API

`GET /api/cobranza/cierre?date=YYYY-MM-DD`

- Solo admin/owner.
- Si `date` falta o no es un día real, usa la fecha de hoy en Venezuela.
- Devuelve `payments`, `receipts`, `totals` y `availability`.
- `availability.receipts` / `availability.movements` avisa cuando la base no
  tiene la tabla correspondiente; la pantalla lo muestra y sigue mostrando
  los pagos.

## Límites

- No reemplaza la conciliación bancaria: solo cuenta los movimientos del día.
- No calcula diferencias contra un arqueo de caja ni contra el banco.
- No incluye comisiones ni metas; eso sigue en Reportes.
- Las anulaciones (142) no aparecen como línea negativa: el pago borrado deja
  de sumar y el comprobante anulado deja de estar en `approved`.

## Pruebas

- `src/lib/collections/daily-close.test.ts`: fechas ISO inválidas, corte
  UTC-4, fin de mes, totales por método/origen/gestor, bolívares y estados de
  movimiento.

## Despliegue

No requiere migración. Basta con publicar el código:

1. Push a `main`.
2. Recargar con **Ctrl + Shift + R**.
3. Abrir `/cobranza/cierre`, elegir ayer y hoy, y comparar el total de pagos
   con la ficha de cada deudor.
