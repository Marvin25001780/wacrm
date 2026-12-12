import { describe, expect, it } from 'vitest';

import {
  activeShiftsAt,
  caracasTime,
  coverageState,
  nextShiftStartMs,
  wfmWindow,
  type WfmShift,
} from '@/lib/atc/wfm';

// 2026-01-05 es lunes. 16:00 UTC = 12:00 en Caracas.
const MONDAY_NOON = Date.UTC(2026, 0, 5, 16, 0, 0);

const weekdayShift: WfmShift = {
  user_id: 'u1',
  weekday: 1,
  start_time: '08:00:00',
  end_time: '17:00:00',
};

describe('activeShiftsAt', () => {
  it('marca el turno que contiene la hora actual', () => {
    const rows = activeShiftsAt([weekdayShift], MONDAY_NOON);
    expect(rows).toHaveLength(1);
    expect(rows[0].user_id).toBe('u1');
    expect(rows[0].start).toBe(Date.UTC(2026, 0, 5, 12, 0, 0));
    expect(rows[0].end).toBe(Date.UTC(2026, 0, 5, 21, 0, 0));
  });

  it('ignora turnos de otro día y fuera de rango', () => {
    expect(
      activeShiftsAt([weekdayShift], Date.UTC(2026, 0, 5, 22, 0, 0))
    ).toHaveLength(0);
    expect(
      activeShiftsAt([{ ...weekdayShift, weekday: 2 }], MONDAY_NOON)
    ).toHaveLength(0);
  });

  it('cuenta el turno nocturno en el día en que empieza', () => {
    const night: WfmShift = {
      user_id: 'u2',
      weekday: 1,
      start_time: '22:00',
      end_time: '06:00',
    };
    // Martes 02:00 en Caracas = 06:00 UTC del martes.
    const rows = activeShiftsAt([night], Date.UTC(2026, 0, 6, 6, 0, 0));
    expect(rows).toHaveLength(1);
    expect(rows[0].start).toBe(Date.UTC(2026, 0, 6, 2, 0, 0));
    expect(rows[0].end).toBe(Date.UTC(2026, 0, 6, 10, 0, 0));
  });

  it('si hay turnos solapados conserva el que termina más tarde', () => {
    const rows = activeShiftsAt(
      [
        weekdayShift,
        { ...weekdayShift, start_time: '10:00', end_time: '20:00' },
      ],
      MONDAY_NOON
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].end).toBe(Date.UTC(2026, 0, 6, 0, 0, 0));
  });
});

describe('nextShiftStartMs', () => {
  it('encuentra el próximo turno de la semana', () => {
    const next = nextShiftStartMs(
      [{ ...weekdayShift, weekday: 2 }],
      'u1',
      MONDAY_NOON
    );
    expect(next).toBe(Date.UTC(2026, 0, 6, 12, 0, 0));
  });

  it('no devuelve un turno que ya empezó', () => {
    const next = nextShiftStartMs([weekdayShift], 'u1', MONDAY_NOON);
    expect(next).toBe(Date.UTC(2026, 0, 12, 12, 0, 0));
  });

  it('devuelve null si el agente no tiene turnos', () => {
    expect(nextShiftStartMs([weekdayShift], 'u2', MONDAY_NOON)).toBeNull();
  });
});

describe('wfmWindow', () => {
  it('empieza a las 00:00 de Caracas', () => {
    const window = wfmWindow(1, MONDAY_NOON);
    expect(window.start).toBe(Date.UTC(2026, 0, 5, 4, 0, 0));
    expect(window.end).toBe(MONDAY_NOON);
  });

  it('acumula los días pedidos y limita a 31', () => {
    const week = wfmWindow(7, MONDAY_NOON);
    expect(week.start).toBe(Date.UTC(2025, 11, 30, 4, 0, 0));
    expect(wfmWindow(99, MONDAY_NOON).start).toBe(
      Date.UTC(2025, 11, 6, 4, 0, 0)
    );
  });
});

describe('coverageState', () => {
  it('prioriza desconexión y pausa', () => {
    expect(
      coverageState({
        onShift: true,
        connected: false,
        agentStatus: 'available',
      })
    ).toBe('offline');
    expect(
      coverageState({ onShift: true, connected: true, agentStatus: 'break' })
    ).toBe('break');
    expect(
      coverageState({ onShift: true, connected: true, agentStatus: 'busy' })
    ).toBe('on_shift');
    expect(
      coverageState({
        onShift: false,
        connected: true,
        agentStatus: 'available',
      })
    ).toBe('off_shift_connected');
  });
});

describe('caracasTime', () => {
  it('convierte UTC a hora local', () => {
    expect(caracasTime(MONDAY_NOON).startsWith('12:00')).toBe(true);
  });
});
