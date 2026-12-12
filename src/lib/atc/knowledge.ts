// ============================================================
// Base de conocimiento ATC (migración 152).
//
// Reglas compartidas por la lista, el visor y el editor. La
// autorización real vive en RLS; estas funciones solo evitan
// ofrecer botones que la base va a rechazar.
// ============================================================

import { hasMinRole, type AccountRole } from '@/lib/auth/roles';

export type KbStatus = 'draft' | 'in_review' | 'approved' | 'archived';

export interface KbArticle {
  id: string;
  account_id: string;
  title: string;
  summary: string | null;
  body: string;
  status: KbStatus;
  issue_code: string | null;
  version: number;
  created_by: string | null;
  updated_by: string | null;
  approved_by: string | null;
  approved_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface KbArticleVersion {
  id: string;
  account_id: string;
  article_id: string;
  version: number;
  title: string;
  summary: string | null;
  body: string;
  status: KbStatus;
  issue_code: string | null;
  changed_by: string | null;
  created_at: string;
}

export interface KbStatusMeta {
  value: KbStatus;
  label: string;
  hint: string;
  /** Clases para badges. */
  badgeClass: string;
}

export const KB_STATUSES: KbStatusMeta[] = [
  {
    value: 'draft',
    label: 'Borrador',
    hint: 'Solo lo ve su autor y administración. Todavía no es una respuesta validada.',
    badgeClass: 'border-border text-muted-foreground',
  },
  {
    value: 'in_review',
    label: 'En revisión',
    hint: 'Espera la aprobación de un administrador.',
    badgeClass: 'border-amber-500/40 text-amber-600 dark:text-amber-400',
  },
  {
    value: 'approved',
    label: 'Aprobado',
    hint: 'Validado y disponible para todo el equipo.',
    badgeClass: 'border-emerald-500/40 text-emerald-600 dark:text-emerald-400',
  },
  {
    value: 'archived',
    label: 'Archivado',
    hint: 'Se conserva como historial, pero no debe usarse en respuestas nuevas.',
    badgeClass: 'border-border text-muted-foreground line-through',
  },
];

export function kbStatusMeta(status: KbStatus | string | null): KbStatusMeta {
  return KB_STATUSES.find((item) => item.value === status) ?? KB_STATUSES[0];
}

/** Solo un administrador u owner puede aprobar o archivar. */
export function kbCanApprove(role: AccountRole | null): boolean {
  return role ? hasMinRole(role, 'admin') : false;
}

/**
 * ¿Puede esta persona editar el artículo? Un agente solo edita sus
 * borradores o lo que está en revisión; lo aprobado lo cambia un
 * administrador para no romper la validación.
 */
export function kbCanEdit(
  article: Pick<KbArticle, 'created_by' | 'status'>,
  role: AccountRole | null,
  userId: string | null
): boolean {
  if (!role) return false;
  if (hasMinRole(role, 'admin')) return true;
  if (!hasMinRole(role, 'agent')) return false;
  if (!userId || article.created_by !== userId) return false;
  return article.status === 'draft' || article.status === 'in_review';
}

/** Estados que puede elegir cada rol en el editor. */
export function kbAllowedStatuses(role: AccountRole | null): KbStatus[] {
  if (kbCanApprove(role)) return ['draft', 'in_review', 'approved', 'archived'];
  if (!role || !hasMinRole(role, 'agent')) return [];
  return ['draft', 'in_review'];
}

/** Recorte de una línea para las listas. */
export function kbExcerpt(text: string | null | undefined, max = 120): string {
  const clean = (text ?? '').replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max).trimEnd()}…`;
}
