// ============================================================
// Lectura paginada de Supabase (bloque 144).
//
// PostgREST devuelve como máximo 1000 filas por petición (o el
// `db-max-rows` del proyecto). Un `.select()` sin `.range()` se
// queda con la primera página sin avisar. Este helper recorre
// páginas hasta agotar la tabla o llegar al tope pedido.
// ============================================================

export const SUPABASE_PAGE_SIZE = 1_000;

export interface PageResult<T> {
  data: T[] | null;
  error: { message: string; code?: string } | null;
}

export interface FetchAllOptions {
  pageSize?: number;
  /** Tope duro para no cargar una tabla sin fin en memoria. */
  maxRows?: number;
}

export interface FetchAllResult<T> {
  rows: T[];
  error: PageResult<T>["error"];
  /** `true` cuando se alcanzó `maxRows` y puede haber más filas. */
  truncated: boolean;
}

/**
 * Ejecuta `load(from, to)` con rangos inclusivos hasta que una
 * página venga incompleta. Si una página falla, devuelve lo ya
 * leído junto con el error para que la pantalla decida.
 */
export async function fetchAllPages<T>(
  load: (from: number, to: number) => PromiseLike<PageResult<T>>,
  options: FetchAllOptions = {},
): Promise<FetchAllResult<T>> {
  const pageSize = Math.max(1, options.pageSize ?? SUPABASE_PAGE_SIZE);
  const maxRows = Math.max(1, options.maxRows ?? 20_000);
  const rows: T[] = [];

  for (let from = 0; from < maxRows; from += pageSize) {
    const to = Math.min(from + pageSize, maxRows) - 1;
    const { data, error } = await load(from, to);

    if (error) return { rows, error, truncated: false };

    const page = data ?? [];
    rows.push(...page);

    // Una página corta significa que ya no hay más filas.
    if (page.length < to - from + 1) {
      return { rows, error: null, truncated: false };
    }
  }

  return { rows, error: null, truncated: true };
}
