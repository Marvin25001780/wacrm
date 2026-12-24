import { describe, expect, it } from 'vitest';

import {
  computeAtcSupervision,
  formatElapsed,
  parseAtcThresholds,
  DEFAULT_ATC_SUPERVISION_THRESHOLDS,
  type SupervisionAgentInput,
} from './supervision';

const NOW = Date.parse('2026-12-22T15:00:00.000Z');
const MINUTE = 60_000;

function agent(
  overrides: Partial<SupervisionAgentInput> = {}
): SupervisionAgentInput {
  return {
    user_id: 'u1',
    name: 'Ana',
    role: 'agent',
    presence: 'online',
    agent_status: 'available',
    status_changed_at: new Date(NOW - 2 * MINUTE).toISOString(),
    status_reason: null,
    active_call: null,
    open_conversations: 0,
    connected_at: new Date(NOW - 30 * MINUTE).toISOString(),
    device_label: 'Chrome en Windows',
    ip: '190.0.0.1',
    last_seen_at: new Date(NOW).toISOString(),
    ...overrides,
  };
}

describe('parseAtcThresholds', () => {
  it('acepta números y cadenas y usa los valores por defecto si faltan', () => {
    const parsed = parseAtcThresholds({ deadTimeMinutes: '3' });
    expect(parsed.errors).toEqual([]);
    expect(parsed.thresholds).toEqual({
      ...DEFAULT_ATC_SUPERVISION_THRESHOLDS,
      deadTimeMinutes: 3,
    });
  });

  it('rechaza valores fuera de rango o no enteros', () => {
    const parsed = parseAtcThresholds({
      deadTimeMinutes: 0,
      bathroomMinutes: 'abc',
      breakMinutes: 10.5,
      connectionMinutes: 5,
    });
    expect(parsed.errors).toHaveLength(4);
    expect(parsed.thresholds).toEqual(DEFAULT_ATC_SUPERVISION_THRESHOLDS);
  });
});

describe('formatElapsed', () => {
  it('formatea segundos, minutos y horas', () => {
    expect(formatElapsed(45)).toBe('45 s');
    expect(formatElapsed(12 * 60 + 5)).toBe('12 min 05 s');
    expect(formatElapsed(60 * 60 + 5 * 60)).toBe('1 h 05 min');
    expect(formatElapsed(null)).toBe('—');
  });
});

describe('computeAtcSupervision', () => {
  it('alerta tiempo muerto cuando está disponible sin llamada ni conversaciones', () => {
    const snapshot = computeAtcSupervision([agent()], DEFAULT_ATC_SUPERVISION_THRESHOLDS, NOW);
    expect(snapshot.agents[0].dead_time_seconds).toBe(120);
    expect(snapshot.alerts).toHaveLength(1);
    expect(snapshot.alerts[0].kind).toBe('dead_time');
    expect(snapshot.alerts[0].id).toBe('dead_time:u1');
  });

  it('no alerta tiempo muerto si tiene una conversación abierta o llamada activa', () => {
    const withConversation = computeAtcSupervision(
      [agent({ open_conversations: 1 })],
      DEFAULT_ATC_SUPERVISION_THRESHOLDS,
      NOW
    );
    expect(withConversation.alerts).toHaveLength(0);
    expect(withConversation.agents[0].dead_time_seconds).toBeNull();

    const withCall = computeAtcSupervision(
      [
        agent({
          active_call: {
            id: 'c1',
            number: '+58412',
            started_at: new Date(NOW - MINUTE).toISOString(),
            answered_at: null,
          },
        }),
      ],
      DEFAULT_ATC_SUPERVISION_THRESHOLDS,
      NOW
    );
    expect(withCall.alerts).toHaveLength(0);
  });

  it('no alerta si el agente está desconectado o no hay bitácora del estado', () => {
    const offline = computeAtcSupervision(
      [agent({ presence: 'offline' })],
      DEFAULT_ATC_SUPERVISION_THRESHOLDS,
      NOW
    );
    expect(offline.alerts).toHaveLength(0);
    expect(offline.agents[0].dead_time_seconds).toBeNull();

    const noLog = computeAtcSupervision(
      [agent({ status_changed_at: null })],
      DEFAULT_ATC_SUPERVISION_THRESHOLDS,
      NOW
    );
    expect(noLog.alerts).toHaveLength(0);
  });

  it('clasifica pausas: baño, descanso y almuerzo con sus umbrales', () => {
    const snapshot = computeAtcSupervision(
      [
        agent({
          user_id: 'bano',
          name: 'Beto',
          agent_status: 'break',
          status_reason: 'bano',
          status_changed_at: new Date(NOW - 16 * MINUTE).toISOString(),
        }),
        agent({
          user_id: 'descanso',
          name: 'Carla',
          agent_status: 'break',
          status_reason: 'descanso',
          status_changed_at: new Date(NOW - 16 * MINUTE).toISOString(),
        }),
        agent({
          user_id: 'almuerzo',
          name: 'Dora',
          agent_status: 'break',
          status_reason: 'almuerzo',
          status_changed_at: new Date(NOW - 45 * MINUTE).toISOString(),
        }),
      ],
      DEFAULT_ATC_SUPERVISION_THRESHOLDS,
      NOW
    );
    // Almuerzo 45 min < 60 min: no alerta. Baño y descanso 16 min > 15: sí.
    expect(snapshot.alerts.map((a) => a.id).sort()).toEqual([
      'pause_bathroom:bano',
      'pause_break:descanso',
    ]);
  });

  it('alerta conexión prolongada con el umbral configurado', () => {
    const threshold = { ...DEFAULT_ATC_SUPERVISION_THRESHOLDS, connectionMinutes: 20 };
    const snapshot = computeAtcSupervision([agent()], threshold, NOW);
    // 30 min conectado, umbral 20 min; además tiempo muerto.
    expect(snapshot.alerts.map((a) => a.kind).sort()).toEqual([
      'connection',
      'dead_time',
    ]);
    expect(snapshot.agents[0].connected_seconds).toBe(30 * 60);
  });

  it('ordena alertas por exceso sobre el umbral y agentes online primero', () => {
    const snapshot = computeAtcSupervision(
      [
        agent({ user_id: 'off', name: 'Zoe', presence: 'offline' }),
        agent({
          user_id: 'on',
          name: 'Ana',
          connected_at: new Date(NOW - 20 * MINUTE).toISOString(),
        }),
        agent({
          user_id: 'break',
          name: 'Beto',
          agent_status: 'break',
          status_reason: 'almuerzo',
          status_changed_at: new Date(NOW - 120 * MINUTE).toISOString(),
        }),
      ],
      DEFAULT_ATC_SUPERVISION_THRESHOLDS,
      NOW
    );
    expect(snapshot.agents.map((a) => a.user_id)).toEqual(['break', 'on', 'off']);
    expect(snapshot.alerts[0].id).toBe('lunch:break');
  });
});
