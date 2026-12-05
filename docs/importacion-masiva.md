# Importación masiva (bloque 144)

## Límites

| Límite | Valor |
|---|---|
| Filas por archivo | 20.000 |
| Tamaño del archivo | 25 MB |
| Filas por página de lectura | 1.000 (PostgREST) |
| Margen del commit | 300 segundos |

Antes, el commit de pagos leía el lote con un `.select()` sin `.range()`:
PostgREST devolvía solo las primeras 1.000 filas y el resto se quedaba sin
importar, sin error visible. La lista de cartera también se cortaba en 1.000
al mostrarse.

## Qué cambió

- El parser ya aceptaba 20.000 filas; ahora el límite de tamaño sube a 25 MB
  para que un Excel de ese tamaño quepa.
- Todas las lecturas grandes usan `fetchAllPages`
  (`src/lib/supabase/fetch-all.ts`): pide de 1.000 en 1.000 hasta agotar o
  llegar a 20.000, y avisa cuando truncó.
- **Pagos**: el commit corre en la RPC
  `collection_payment_import_commit(p_batch_id)` (migración 143). Antes se
  hacía una petición HTTP por fila; con miles de filas no terminaba. Si la
  143 no está aplicada, la ruta cae al camino anterior ya paginado.
- **Cartera**: el commit sigue siendo
  `collection_import_commit(p_batch_id)`, pero la función tiene 300 s de
  margen. Todo el lote sigue siendo una sola transacción.
- **Cartera (pantalla)**: carga hasta 20.000 deudores y muestra 100 por
  página. Los filtros y los totales se calculan sobre todo lo cargado.
- **Panel**: deudores, PTP y pagos del mes se leen paginados, para que los
  totales no se queden en las primeras 1.000 filas.
- **Filas de relleno**: una fila con menos de 3 celdas no puede ser una cuota
  (le faltan nombre, folio o monto). El parser la descarta antes de contar el
  límite de 20.000 y la reporta como “filas vacías ignoradas” en pantalla. Un
  archivo de 66.000 líneas con 56.000 filas de relleno entra como ~10.000.
- **Cuota 0**: si el sistema de origen numera las cuotas desde 0, el 0 se
  trata como vacío y se numera 1, 2, 3… por folio según el vencimiento. Queda
  como advertencia en la vista previa.

## Flujo

1. `POST /api/cobranza/import/parse` (o `/payments/import/parse`) guarda el
   archivo y las filas crudas en lotes de 500.
2. `validate` lee todas las filas paginadas, normaliza y guarda el resultado.
3. `commit` confirma. Cartera usa la RPC de la 075; pagos usa la RPC de la 143.
4. La pantalla muestra el resumen con creados, errores y total.

## Si un lote no termina

- Revisa que la migración 143 esté aplicada.
- Un archivo de más de 20.000 filas se rechaza en el parseo, antes de crear el
  lote.
- Un commit que falle por tiempo deja el lote en `validated`; se puede volver
  a confirmar sin duplicar, porque las filas ya importadas cambian a
  `imported` y el bucle solo toma `valid`/`warning`.

## Pruebas

- `src/lib/supabase/fetch-all.test.ts`: páginas completas, página corta,
  tope y error a mitad de camino.
- Manual: subir un CSV de 5.000 filas, validar, confirmar y comprobar que el
  resumen y la cartera muestran las 5.000. Repetir con un archivo de 20.001
  filas para ver el rechazo.
