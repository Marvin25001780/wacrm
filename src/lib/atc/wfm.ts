// ============================================================
// WFM de ATC — cobertura del chat en hora de Venezuela.
//
// Lógica pura sobre lo que ya existe en la 120/121:
//   * `agent_shifts`     → turnos semanales recurrentes;
//   * `agent_status_log` → bitácora de estados;
//   * `member_presence`  → estado operativo actual.
//
// No crea tablas nuevas. Aquí solo se responde:
//   - quién está en turno en este instante,
//   - cuándo empieza su próximo turno,
//   - cómo se convierte eso a la hora del negocio.
//
// La ventana de adherencia se calcula con `computeAdherenceReport`
// de `@/lib/telephony/adherence`; este archivo no la duplica.
// ============================================================

import {
  BUSINESS_TZ_OFFSET_MINUTES,
  localDayStartMs,
  localWeekday,
  parseTimeToMinutes,
} from '@/lib/telephony/adherence';

const MS_MINUTE = 60_000;
const MS_DAY = 24 * 60 * MS_MINUTE;

/** Fila mínima de `agent_shifts` que necesita el cálculo. */
export interface WfmShift {
  id?: string;
  user_id: string;
  /** 0 = domingo … 6 = sábado, en hora local. */
  weekday: number;
  /** `HH:MM` o `HH:MM:SS`. */
  start_time: string;
  end_time: string;
}

export interface ActiveShift {
  user_id: string;
  /** Inicio absoluto del turno vigilado (no recortado). */
  start: number;
  end: number;
}

/**
 * Turnos activos en `atMs`. Un turno que cruza medianoche se cuenta
 * en el día en que empezó. Si hay dos turnos solapados del mismo
 * agente, gana el que termina más tarde.
 */
export function activeShiftsAt(
  shifts: WfmShift[],
  atMs: number
): ActiveShift[] {
  const active = new Map<string, ActiveShift>();
  const today = localDayStartMs(atMs);

  // Un día antes y uno después: alcanza para turnos nocturnos.
  for (let day = today - MS_DAY; day <= today + MS_DAY; day += MS_DAY) {
    const weekday = localWeekday(day);

    for (const shift of shifts) {
      if (shift.weekday !== weekday) continue;

      const startMinutes = parseTimeToMinutes(shift.start_time);
      const endMinutes = parseTimeToMinutes(shift.end_time);
      if (startMinutes === null || endMinutes === null) continue;
      if (startMinutes === endMinutes) continue;

      const start = day + startMinutes * MS_MINUTE;
      let end = day + endMinutes * MS_MINUTE;
      if (end <= start) end += MS_DAY;

      if (atMs < start || atMs >= end) continue;

      const previous = active.get(shift.user_id);
      if (!previous || end > previous.end) {
        active.set(shift.user_id, { user_id: shift.user_id, start, end });
      }
    }
  }

  return [...active.values()];
}

/**
 * Próximo inicio de turno estrictamente posterior a `fromMs`. Busca
 * 8 días hacia adelante para cubrir una semana completa sin depender
 * del día en que se consulte.
 */
export function nextShiftStartMs(
  shifts: WfmShift[],
  userId: string,
  fromMs: number
): number | null {
  let best: number | null = null;
  const today = localDayStartMs(fromMs);

  for (let day = today; day <= today + 8 * MS_DAY; day += MS_DAY) {
    const weekday = localWeekday(day);

    for (const shift of shifts) {
      if (shift.user_id !== userId || shift.weekday !== weekday) continue;

      const startMinutes = parseTimeToMinutes(shift.start_time);
      if (startMinutes === null) continue;

      const start = day + startMinutes * MS_MINUTE;
      if (start > fromMs && (best === null || start < best)) best = start;
    }
  }

  return best;
}

/** Hora local del negocio (`HH:MM`, 24 h). */
export function caracasTime(ms: number): string {
  return new Date(ms).toLocaleTimeString('es-VE', {
    timeZone: 'America/Caracas',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

/** Día y hora local, para el próximo turno (`lun, 08:00`). */
export function caracasDayTime(ms: number): string {
  return new Date(ms).toLocaleString('es-VE', {
    timeZone: 'America/Caracas',
    weekday: 'short',
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

/** Ventana en milisegundos para hoy o para los últimos N días. */
export function wfmWindow(
  days: number,
  nowMs: number
): { start: number; end: number } {
  const safeDays = Math.min(31, Math.max(1, Math.floor(days)));
  const today = localDayStartMs(nowMs);
  return {
    start: today - (safeDays - 1) * MS_DAY,
    end: nowMs,
  };
}

/** Etiqueta corta del estado de presencia operativa. */
export type CoverageState =
  'on_shift' | 'break' | 'off_shift_connected' | 'offline';

export function coverageState(input: {
  onShift: boolean;
  connected: boolean;
  agentStatus: string | null;
}): CoverageState {
  if (!input.connected) return 'offline';
  if (input.agentStatus === 'break') return 'break';
  if (input.onShift) return 'on_shift';
  return 'off_shift_connected';
}

/** Offset usado por las funciones; se expone para pruebas. */
export const WFM_TZ_OFFSET_MINUTES = BUSINESS_TZ_OFFSET_MINUTES;
