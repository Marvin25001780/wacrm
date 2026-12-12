import { describe, expect, it } from 'vitest';

import {
  KB_STATUSES,
  kbAllowedStatuses,
  kbCanApprove,
  kbCanEdit,
  kbExcerpt,
  kbStatusMeta,
} from '@/lib/atc/knowledge';

describe('estados de conocimiento', () => {
  it('traduce los cuatro estados y cae a borrador', () => {
    expect(kbStatusMeta('approved').label).toBe('Aprobado');
    expect(kbStatusMeta('in_review').label).toBe('En revisión');
    expect(kbStatusMeta('archived').label).toBe('Archivado');
    expect(kbStatusMeta('desconocido').label).toBe('Borrador');
  });

  it('solo administración aprueba', () => {
    expect(kbCanApprove('owner')).toBe(true);
    expect(kbCanApprove('admin')).toBe(true);
    expect(kbCanApprove('agent')).toBe(false);
    expect(kbCanApprove('viewer')).toBe(false);
    expect(kbCanApprove(null)).toBe(false);
  });

  it('limita los estados disponibles por rol', () => {
    expect(kbAllowedStatuses('admin')).toEqual([
      'draft',
      'in_review',
      'approved',
      'archived',
    ]);
    expect(kbAllowedStatuses('agent')).toEqual(['draft', 'in_review']);
    expect(kbAllowedStatuses('viewer')).toEqual([]);
  });
});

describe('permiso de edición', () => {
  const draft = { created_by: 'u1', status: 'draft' as const };
  const approved = { created_by: 'u1', status: 'approved' as const };

  it('el autor edita su borrador y lo que está en revisión', () => {
    expect(kbCanEdit(draft, 'agent', 'u1')).toBe(true);
    expect(
      kbCanEdit({ created_by: 'u1', status: 'in_review' }, 'agent', 'u1')
    ).toBe(true);
  });

  it('el autor no puede editar lo aprobado', () => {
    expect(kbCanEdit(approved, 'agent', 'u1')).toBe(false);
  });

  it('otro agente no puede editar el borrador ajeno', () => {
    expect(kbCanEdit(draft, 'agent', 'u2')).toBe(false);
  });

  it('administración edita cualquier estado', () => {
    expect(kbCanEdit(draft, 'admin', 'u2')).toBe(true);
    expect(kbCanEdit(approved, 'owner', 'u2')).toBe(true);
  });

  it('un lector no edita nada', () => {
    expect(kbCanEdit(draft, 'viewer', 'u1')).toBe(false);
  });
});

describe('kbExcerpt', () => {
  it('compacta espacios y recorta', () => {
    expect(kbExcerpt('  hola   mundo \n nuevo  ')).toBe('hola mundo nuevo');
    expect(kbExcerpt('abcdefghij', 4)).toBe('abcd…');
    expect(kbExcerpt(null)).toBe('');
  });
});

describe('catálogo', () => {
  it('mantiene los cuatro estados en orden de trabajo', () => {
    expect(KB_STATUSES.map((item) => item.value)).toEqual([
      'draft',
      'in_review',
      'approved',
      'archived',
    ]);
  });
});
