// ============================================================
// Presencia de datos en la analítica de cobranza.
//
// La pantalla no debe decir "Sin datos" cuando el negocio sí tiene
// cartera: eso fue justo lo que pasó cuando una vista de reportes
// llegaba vacía. La decisión se aísla aquí para poder probarla sin
// montar React.
// ============================================================

export interface ReportPresence {
  /** Fila de `v_collection_aging`; null si la vista no devolvió nada. */
  aging: unknown | null;
  recoveryRows: number;
  promiseStatsRows: number;
  /** Conteos directos de las tablas de cartera (null si fallaron). */
  debtors: number | null;
  pendingInstallments: number | null;
}

/**
 * Hay algo que reportar si cualquier fuente trae datos. Un deudor sin
 * cuotas pendientes cuenta como cartera existente: la página debe
 * mostrarse con ceros, no como si el negocio estuviera vacío.
 */
export function hasReportData(input: ReportPresence): boolean {
  return (
    input.aging !== null ||
    input.recoveryRows > 0 ||
    input.promiseStatsRows > 0 ||
    (input.debtors ?? 0) > 0 ||
    (input.pendingInstallments ?? 0) > 0
  );
}

/**
 * El aging llegó en cero pero hay cuotas abiertas: la vista no está
 * contando lo importado. Se avisa en vez de pintar todo en cero.
 */
export function agingMissesInstallments(input: {
  agingTotal: number;
  pendingInstallments: number | null;
}): boolean {
  return input.agingTotal === 0 && (input.pendingInstallments ?? 0) > 0;
}
