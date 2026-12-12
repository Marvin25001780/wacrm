import { describe, expect, it } from 'vitest';

import {
  atcChannelLabel,
  computeAtcMetrics,
  formatAtcHours,
  formatAtcMinutes,
  formatAtcPercent,
  type AtcConversationMetricRow,
  type AtcEscalationMetricRow,
} from '@/lib/atc/metrics';

// Fechas locales para que el cálculo no dependa de la zona horaria
// de la máquina que corre las pruebas.
const from = new Date(2026, 0, 1);
const to = new Date(2026, 0, 3, 23, 59, 59);
const at = (day: number, hour: number, minute = 0) =>
  new Date(2026, 0, day, hour, minute).toISOString();

function conversation(
  overrides: Partial<AtcConversationMetricRow>
): AtcConversationMetricRow {
  return {
    id: 'c1',
    channel: 'whatsapp',
    status: 'closed',
    created_at: at(1, 10),
    first_human_reply_at: null,
    closed_at: null,
    last_closed_at: null,
    reopen_count: 0,
    assigned_agent_id: null,
    issue_code: null,
    close_reason: null,
    ...overrides,
  };
}

function escalation(
  overrides: Partial<AtcEscalationMetricRow>
): AtcEscalationMetricRow {
  return {
    id: 'e1',
    status: 'accepted',
    conversation_id: 'c1',
    to_queue_id: 'q1',
    created_at: at(1, 10),
    accepted_at: null,
    returned_at: null,
    ...overrides,
  };
}

describe('computeAtcMetrics', () => {
  const conversations: AtcConversationMetricRow[] = [
    conversation({
      id: 'c1',
      created_at: at(1, 10),
      first_human_reply_at: at(1, 10, 30),
      closed_at: at(1, 12),
      last_closed_at: at(1, 12),
      assigned_agent_id: 'a1',
    }),
    conversation({
      id: 'c2',
      channel: 'webchat',
      created_at: at(2, 9),
      first_human_reply_at: at(2, 9, 15),
      closed_at: at(2, 10),
      last_closed_at: at(2, 10),
      reopen_count: 1,
      assigned_agent_id: 'a1',
      issue_code: 'pago_no_aplicado',
    }),
    conversation({
      id: 'c3',
      status: 'open',
      created_at: at(3, 8),
      closed_at: null,
      last_closed_at: null,
    }),
    // Fuera del período: no debe contar.
    conversation({
      id: 'c4',
      created_at: at(-10, 8),
      closed_at: null,
      last_closed_at: null,
      status: 'closed',
    }),
  ];

  const escalations: AtcEscalationMetricRow[] = [
    escalation({
      id: 'e1',
      conversation_id: 'c1',
      status: 'accepted',
      accepted_at: at(1, 10, 20),
    }),
    escalation({
      id: 'e2',
      conversation_id: 'c2',
      status: 'returned',
      returned_at: at(2, 11),
    }),
    escalation({
      id: 'e3',
      conversation_id: 'c1',
      status: 'pending',
      created_at: at(3, 9),
    }),
  ];

  const metrics = computeAtcMetrics({
    conversations,
    escalations,
    from,
    to,
    backlog: { openNow: 1, pendingNow: 0, escalatedNow: 0, snoozedNow: 0 },
  });

  it('cuenta solo lo creado y resuelto dentro del período', () => {
    expect(metrics.totals.created).toBe(3);
    expect(metrics.totals.resolved).toBe(2);
    expect(metrics.totals.openNow).toBe(1);
  });

  it('promedia la primera respuesta humana con su muestra', () => {
    expect(metrics.frtMinutes).toBeCloseTo(22.5, 5);
    expect(metrics.frtSample).toBe(2);
  });

  it('promedia el tiempo de resolución en horas', () => {
    expect(metrics.resolutionHours).toBeCloseTo(1.5, 5);
    expect(metrics.resolutionSample).toBe(2);
  });

  it('calcula reaperturas sobre casos con cierre registrado', () => {
    expect(metrics.reopenRate).toBeCloseTo(0.5, 5);
    expect(metrics.reopenSample).toBe(2);
  });

  it('calcula escalamiento por conversación única y rebotes sobre decididos', () => {
    expect(metrics.escalationRate).toBeCloseTo(2 / 3, 5);
    expect(metrics.bounceRate).toBeCloseTo(0.5, 5);
    expect(metrics.bounceSample).toBe(2);
  });

  it('agrupa por agente, cola y motivo', () => {
    const a1 = metrics.byAgent.find((row) => row.agentId === 'a1');
    expect(a1).toEqual({
      agentId: 'a1',
      total: 2,
      resolved: 2,
      open: 0,
      frtMinutes: 22.5,
    });

    const unassigned = metrics.byAgent.find((row) => row.agentId === null);
    expect(unassigned?.total).toBe(1);
    expect(unassigned?.open).toBe(1);

    expect(metrics.byQueue[0]).toMatchObject({
      queueId: 'q1',
      total: 3,
      pending: 1,
      accepted: 1,
      returned: 1,
    });
    expect(metrics.byQueue[0].waitMinutes).toBeCloseTo(20, 5);

    expect(metrics.byIssue).toEqual([{ issue: 'pago_no_aplicado', total: 1 }]);
  });

  it('construye una serie diaria del tamaño del período', () => {
    expect(metrics.daily).toHaveLength(3);
    expect(metrics.daily[0]).toMatchObject({ created: 1, resolved: 1 });
    expect(metrics.daily[1]).toMatchObject({ created: 1, resolved: 1 });
    expect(metrics.daily[2]).toMatchObject({ created: 1, resolved: 0 });
  });

  it('devuelve null en vez de cero cuando no hay muestra', () => {
    const empty = computeAtcMetrics({
      conversations: [],
      escalations: [],
      from,
      to,
    });
    expect(empty.frtMinutes).toBeNull();
    expect(empty.resolutionHours).toBeNull();
    expect(empty.reopenRate).toBeNull();
    expect(empty.bounceRate).toBeNull();
    expect(empty.daily).toHaveLength(3);
  });
});

describe('formato de métricas', () => {
  it('formatea minutos y horas', () => {
    expect(formatAtcMinutes(null)).toBe('—');
    expect(formatAtcMinutes(42)).toBe('42 min');
    expect(formatAtcMinutes(125)).toBe('2 h 5 min');
    expect(formatAtcHours(null)).toBe('—');
    expect(formatAtcHours(0.5)).toBe('30 min');
    expect(formatAtcHours(2.25)).toBe('2.3 h');
  });

  it('formatea porcentajes', () => {
    expect(formatAtcPercent(null)).toBe('—');
    expect(formatAtcPercent(0.256)).toBe('25.6 %');
  });

  it('traduce los canales', () => {
    expect(atcChannelLabel('whatsapp')).toBe('WhatsApp');
    expect(atcChannelLabel('webchat')).toBe('Webchat');
    expect(atcChannelLabel(null)).toBe('Sin canal');
  });
});
