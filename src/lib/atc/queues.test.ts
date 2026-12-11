import { describe, expect, it } from 'vitest';

import {
  atcQueueKindLabel,
  parseAtcFormFields,
  type AtcFormField,
} from '@/lib/atc/queues';

describe('parseAtcFormFields', () => {
  it('normaliza un formulario bien formado', () => {
    const fields = parseAtcFormFields([
      { key: 'cedula', label: 'Cédula', type: 'text', required: true },
      { key: 'monto', label: 'Monto', type: 'number' },
    ]);

    expect(fields).toEqual<AtcFormField[]>([
      {
        key: 'cedula',
        label: 'Cédula',
        type: 'text',
        required: true,
        options: undefined,
      },
      {
        key: 'monto',
        label: 'Monto',
        type: 'number',
        required: false,
        options: undefined,
      },
    ]);
  });

  it('descarta campos sin clave y tipos desconocidos', () => {
    const fields = parseAtcFormFields([
      { label: 'Sin clave' },
      { key: 'raro', label: 'Raro', type: 'galaxy' },
      'no-es-objeto',
    ]);

    expect(fields).toHaveLength(1);
    expect(fields[0].key).toBe('raro');
    expect(fields[0].type).toBe('text');
  });

  it('tolera valores que no son arreglos', () => {
    expect(parseAtcFormFields(null)).toEqual([]);
    expect(parseAtcFormFields('[]')).toEqual([]);
    expect(parseAtcFormFields({})).toEqual([]);
  });

  it('conserva las opciones de un select', () => {
    const [field] = parseAtcFormFields([
      {
        key: 'banco',
        label: 'Banco',
        type: 'select',
        options: ['Banesco', 'Mercantil'],
      },
    ]);

    expect(field.options).toEqual(['Banesco', 'Mercantil']);
  });
});

describe('atcQueueKindLabel', () => {
  it("traduce los tipos conocidos y cae a 'Otra cola'", () => {
    expect(atcQueueKindLabel('payments')).toBe('Validación de pagos');
    expect(atcQueueKindLabel('n2')).toBe('Soporte N2');
    expect(atcQueueKindLabel('desconocido')).toBe('Otra cola');
    expect(atcQueueKindLabel(null)).toBe('Otra cola');
  });
});
