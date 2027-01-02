import type { AccountRole } from "@/lib/auth/roles";

export interface Profile {
  id: string;
  user_id: string;
  full_name: string;
  email: string;
  avatar_url?: string;
  /**
   * Legacy free-form role column from migration 001. Never read
   * by the app since 017_account_sharing.sql introduced the typed
   * `account_role` enum. Flagged for removal in a later cleanup
   * migration — kept on the type so existing destructures don't
   * break.
   */
  role: string;
  /**
   * Opted-in beta feature keys for this account. The column survives
   * for future beta gates; no current feature reads it (Flows was
   * the last user and went to soft-GA in PR #134). Defaults to `[]`
   * for every profile; toggled per-account via a direct UPDATE on
   * the `profiles` row.
   */
  beta_features?: string[];
  /**
   * Account this profile is a member of. Added by
   * `017_account_sharing.sql`; NOT NULL in the DB post-backfill.
   * Optional on the type only because older serialised payloads
   * (cached client state, test fixtures) may not have it yet.
   */
  account_id?: string;
  /**
   * Caller's role within their account. Source of truth for every
   * role-gated UI / API check — call `hasMinRole` from
   * `@/lib/auth/roles` rather than comparing this string directly.
   */
  account_role?: AccountRole;
  /** 068 — Industry chosen in the welcome wizard (user-level). */
  industry?: string | null;
  /** 068 — Job title chosen in the welcome wizard (user-level). */
  role_title?: string | null;
  /**
   * 068 — When the welcome wizard was completed OR skipped. NULL
   * keeps the wizard popping up on every dashboard entry: savers and
   * skippers both stamp it, so a one-time visit is guaranteed.
   */
  onboarding_completed_at?: string | null;
  created_at: string;
}

// ============================================================
// Account-sharing entities (017_account_sharing.sql)
// ============================================================

export interface Account {
  id: string;
  name: string;
  /** Subdominio único del negocio (migración 165). */
  slug?: string | null;
  /** auth.users.id of the immutable owner. */
  owner_user_id: string;
  /** 068 — Lead sources declared in the welcome wizard. */
  lead_sources?: string[];
  /** 068 — Up to 2 goals chosen in the welcome wizard. */
  goals?: string[];
  /** 068 — Declared team size (e.g. '6_10'). */
  team_size?: string | null;
  /** 068 — Optional website / social profile. */
  website?: string | null;
  /**
   * 069 — Short-wizard seal per BUSINESS. NULL keeps the 3-step
   * wizard (lead sources / goals / team size) appearing for admins.
   */
  onboarding_completed_at?: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * Hydrated member row for the Settings → Members tab. Combines
 * the profile and its account_role for a single member of the
 * caller's account. Sensitive fields (email) are populated only
 * when the caller has admin+ — agents and viewers see name +
 * avatar + role only.
 */
export interface AccountMember {
  user_id: string;
  /** `profiles.id` del miembro (necesario para team_members.profile_id). */
  profile_id?: string | null;
  /** Nombre efectivo en ESTE negocio (alias → perfil → correo). */
  full_name: string;
  /**
   * Alias propio del negocio (migración 110). `null` = sin alias; la
   * persona se muestra con su nombre global de `profiles`.
   */
  display_name: string | null;
  email: string | null;
  avatar_url: string | null;
  role: AccountRole;
  joined_at: string;
  /** 119 — habilidades del agente en este negocio (vacío = ninguna). */
  agent_skills?: string[];
}

/**
 * One row of the workspace switcher (066_account_members.sql).
 * A user can belong to several accounts at once; this is the pairing
 * of the account they belong to and the role they hold *in it* —
 * which may differ from their role in the active account.
 *
 * `role` is the role in THIS account; `is_active` marks the one
 * `profiles.account_id` currently points at, i.e. the account every
 * RLS-scoped query in the app is scoped to right now.
 */
export interface WorkspaceMembership {
  account_id: string;
  name: string;
  /** Subdominio del negocio (null si la migración 165 aún no se aplicó). */
  slug: string | null;
  role: AccountRole;
  is_active: boolean;
}

/**
 * Outstanding invite link row. `token_hash` is intentionally
 * absent — it lives only in the DB and on the server. The
 * plaintext token is returned once at creation time and surfaced
 * via the invite URL; never re-emitted.
 */
export interface AccountInvitation {
  id: string;
  account_id: string;
  /** Roles offered via invite — owner is never offered. */
  role: Exclude<AccountRole, "owner">;
  created_by_user_id: string | null;
  label: string | null;
  created_at: string;
  expires_at: string;
  accepted_at: string | null;
  accepted_by_user_id: string | null;
}

export interface Contact {
  id: string;
  user_id: string;
  account_id: string;
  phone: string;
  /** Digits-only form of `phone`, generated by the DB (migration 022)
   *  and unique per account. Read-only. */
  phone_normalized?: string;
  name?: string;
  email?: string;
  /** Cédula / Documento del cliente (migration 049). Usado junto con
   *  phone/email para asociar automáticamente el lead de la persona. */
  document?: string | null;
  company?: string;
  /** Linked company (migration 031). NULL when the contact has no
   *  company registered. `company` stays as the free-text label for
   *  backwards compatibility and CSV export. */
  organization_id?: string | null;
  /** Lead source / origen del contacto (migration 031). Free-text slug,
   *  e.g. 'manual', 'whatsapp', 'webchat', 'import', 'referral',
   *  'campaign', 'other'. */
  source?: string | null;
  avatar_url?: string;
  created_at: string;
  updated_at: string;
  /** Hydrated by queries that embed `contact_tags(tags(*))` (e.g. the
   *  Inbox conversation list, for tag filtering). Absent otherwise. */
  tags?: Tag[];
  /** Hydrated by queries that embed `organization:organizations(*)`. */
  organization?: Organization;
}

// ============================================================
// Organizations / Empresas (migration 031)
// ============================================================

export interface Organization {
  id: string;
  /** Tenancy key — NOT NULL. */
  account_id: string;
  /** Original author (audit). Never used for tenancy isolation. */
  user_id: string;
  /** Agente responsable de la empresa (opcional). */
  owner_user_id?: string | null;
  name: string;
  industry?: string | null;
  website?: string | null;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  city?: string | null;
  country?: string | null;
  /** RIF / identificación fiscal. */
  tax_id?: string | null;
  notes?: string | null;
  created_at: string;
  updated_at: string;
  /** Hydrated count of linked contacts (list queries embed
   *  `contacts(count)`). Absent otherwise. */
  contact_count?: number;
  /** Hydrated responsible agent. */
  owner?: Profile;
}

/** Origen del contacto (lead source) — valor almacenado + etiqueta. */
export const CONTACT_SOURCES: { value: string; label: string }[] = [
  { value: 'manual', label: 'Manual' },
  { value: 'whatsapp', label: 'WhatsApp' },
  { value: 'webchat', label: 'Webchat' },
  { value: 'import', label: 'Importación' },
  { value: 'referral', label: 'Referido' },
  { value: 'campaign', label: 'Campaña' },
  { value: 'other', label: 'Otro' },
];

/** Etiqueta legible para un `source`; devuelve el valor crudo si es
 *  desconocido (o cadena vacía si es null/undefined). */
export function contactSourceLabel(value?: string | null): string {
  if (!value) return '';
  return CONTACT_SOURCES.find((s) => s.value === value)?.label ?? value;
}

// ============================================================
// Leads / Prospectos (migration 032)
// ============================================================

export type LeadStatus =
  | 'new'
  | 'contacted'
  | 'qualified'
  | 'unqualified'
  | 'converted';

/** Estado del lead — valor almacenado + etiqueta legible. */
export const LEAD_STATUSES: { value: LeadStatus; label: string }[] = [
  { value: 'new', label: 'Nuevo' },
  { value: 'contacted', label: 'Contactado' },
  { value: 'qualified', label: 'Calificado' },
  { value: 'unqualified', label: 'Descartado' },
  { value: 'converted', label: 'Convertido' },
];

/** Etiqueta legible para un estado de lead. */
export function leadStatusLabel(value?: string | null): string {
  if (!value) return '';
  return LEAD_STATUSES.find((s) => s.value === value)?.label ?? value;
}

export interface Lead {
  id: string;
  /** Tenancy key — NOT NULL. */
  account_id: string;
  /** Autor original (auditoría). Nunca se usa para aislamiento. */
  user_id: string;
  /** Agente responsable (profiles.id). */
  assigned_to?: string | null;
  name: string;
  phone?: string | null;
  email?: string | null;
  /** Cédula / Documento del prospecto (migration 049). */
  document?: string | null;
  company?: string | null;
  organization_id?: string | null;
  job_title?: string | null;
  source?: string | null;
  /** Contacto vinculado (migration 049) — "un lead por persona". El
   *  helper `ensureLeadForContact` lo asocia y mantiene al día. */
  contact_id?: string | null;
  status: LeadStatus;
  /** Producto / servicio de interés. */
  interest?: string | null;
  value: number;
  currency?: string | null;
  notes?: string | null;
  /** Resultado de la conversión (NULL hasta convertir). */
  converted_contact_id?: string | null;
  converted_deal_id?: string | null;
  converted_at?: string | null;
  created_at: string;
  updated_at: string;
  /** Hidratado por consultas que embeben `assignee:profiles(*)`. */
  assignee?: Profile;
  /** Hidratado por consultas que embeben `organization:organizations(*)`. */
  organization?: Organization;
}

// ============================================================
// Activities / Actividades (migration 033)
// ============================================================

export type ActivityType =
  | 'call'
  | 'meeting'
  | 'task'
  | 'email'
  | 'whatsapp'
  | 'visit'
  | 'other';

/** Tipo de actividad — valor almacenado + etiqueta legible. */
export const ACTIVITY_TYPES: { value: ActivityType; label: string }[] = [
  { value: 'call', label: 'Llamada' },
  { value: 'meeting', label: 'Reunión' },
  { value: 'task', label: 'Tarea' },
  { value: 'email', label: 'Correo' },
  { value: 'whatsapp', label: 'WhatsApp' },
  { value: 'visit', label: 'Visita' },
  { value: 'other', label: 'Otra' },
];

export type ActivityStatus = 'pending' | 'done' | 'cancelled';

/** Estado de actividad — valor almacenado + etiqueta legible. */
export const ACTIVITY_STATUSES: { value: ActivityStatus; label: string }[] = [
  { value: 'pending', label: 'Pendiente' },
  { value: 'done', label: 'Completada' },
  { value: 'cancelled', label: 'Cancelada' },
];

export type ActivityPriority = 'low' | 'medium' | 'high';

/** Prioridad de actividad — valor almacenado + etiqueta legible. */
export const ACTIVITY_PRIORITIES: { value: ActivityPriority; label: string }[] = [
  { value: 'low', label: 'Baja' },
  { value: 'medium', label: 'Media' },
  { value: 'high', label: 'Alta' },
];

// --- Llamadas (solo aplican a actividades type = 'call') -------------
export type CallDirection = 'inbound' | 'outbound';

/** Dirección de la llamada — valor almacenado + etiqueta legible. */
export const CALL_DIRECTIONS: { value: CallDirection; label: string }[] = [
  { value: 'outbound', label: 'Saliente' },
  { value: 'inbound', label: 'Entrante' },
];

export type CallResult =
  | 'answered'
  | 'no_answer'
  | 'busy'
  | 'failed'
  | 'voicemail';

/** Resultado de la llamada — valor almacenado + etiqueta legible. */
export const CALL_RESULTS: { value: CallResult; label: string }[] = [
  { value: 'answered', label: 'Contestada' },
  { value: 'no_answer', label: 'No contestada' },
  { value: 'busy', label: 'Ocupado' },
  { value: 'failed', label: 'Fallida' },
  { value: 'voicemail', label: 'Buzón de voz' },
];

/** Etiquetas de conveniencia. */
export function callDirectionLabel(value?: string | null): string {
  if (!value) return '';
  return CALL_DIRECTIONS.find((d) => d.value === value)?.label ?? value;
}
export function callResultLabel(value?: string | null): string {
  if (!value) return '';
  return CALL_RESULTS.find((r) => r.value === value)?.label ?? value;
}

// ============================================================
// Telefonía / Contact center (migration 112)
// ============================================================
// La media la pone LiveKit; aquí solo se modela el estado de la
// llamada. `activities` sigue siendo el registro que alimenta las
// métricas históricas: al colgar se crea una actividad type='call'.

export type CallSessionStatus =
  | 'ringing'
  | 'active'
  | 'ended'
  | 'missed'
  | 'failed'
  | 'cancelled';

export const CALL_SESSION_STATUSES: {
  value: CallSessionStatus;
  label: string;
}[] = [
  { value: 'ringing', label: 'Sonando' },
  { value: 'active', label: 'En curso' },
  { value: 'ended', label: 'Finalizada' },
  { value: 'missed', label: 'Perdida' },
  { value: 'failed', label: 'Fallida' },
  { value: 'cancelled', label: 'Cancelada' },
];

export type CallTranscriptStatus =
  | 'none'
  | 'pending'
  | 'processing'
  | 'done'
  | 'failed';

export const CALL_TRANSCRIPT_STATUSES: {
  value: CallTranscriptStatus;
  label: string;
}[] = [
  { value: 'none', label: 'Sin transcribir' },
  { value: 'pending', label: 'En cola' },
  { value: 'processing', label: 'Transcribiendo' },
  { value: 'done', label: 'Transcrita' },
  { value: 'failed', label: 'Error' },
];

/** Disponibilidad operativa del agente (no confundir con online/away). */
export type AgentStatus = 'available' | 'busy' | 'wrap_up' | 'break';

export const AGENT_STATUSES: { value: AgentStatus; label: string }[] = [
  { value: 'available', label: 'Disponible' },
  { value: 'busy', label: 'Ocupado' },
  { value: 'wrap_up', label: 'Cierre' },
  { value: 'break', label: 'Pausa' },
];

/** Resultado con el que el agente cierra una llamada (migración 113). */
export type CallDisposition =
  | 'sale'
  | 'quote'
  | 'support'
  | 'complaint'
  | 'follow_up'
  | 'not_interested'
  | 'wrong_number'
  | 'other';

export const CALL_DISPOSITIONS: {
  value: CallDisposition;
  label: string;
}[] = [
  { value: 'sale', label: 'Venta' },
  { value: 'quote', label: 'Cotización' },
  { value: 'support', label: 'Soporte' },
  { value: 'complaint', label: 'Reclamo' },
  { value: 'follow_up', label: 'Seguimiento' },
  { value: 'not_interested', label: 'No interesado' },
  { value: 'wrong_number', label: 'Número equivocado' },
  { value: 'other', label: 'Otro' },
];

export interface TelephonyConfig {
  id: string;
  account_id: string;
  enabled: boolean;
  provider: 'livekit';
  outbound_caller_id: string | null;
  sip_outbound_trunk_id: string | null;
  inbound_numbers: string[];
  recording_enabled: boolean;
  transcription_enabled: boolean;
  /** 116 — segundos máximos de espera en cola (0 = sin límite). */
  queue_max_wait_seconds: number;
  /** 119 — habilidades que debe tener el agente (vacío = ninguna). */
  required_skills: string[];
  /** 119 — segundos antes de levantar el requisito (0 = sin desbordamiento). */
  skill_overflow_seconds: number;
  /** 123 — segundos que timbra una transferencia antes de volver a la cola. */
  transfer_ring_timeout_seconds?: number;
  /** 123 — transferencias máximas por llamada (0 = sin límite). */
  max_transfers_per_call?: number;
  created_by?: string | null;
  created_at: string;
  updated_at: string;
}

export interface CallSession {
  id: string;
  account_id: string;
  direction: CallDirection;
  provider: 'livekit' | 'manual';
  room_name: string;
  status: CallSessionStatus;
  from_number: string | null;
  to_number: string | null;
  contact_id: string | null;
  lead_id: string | null;
  conversation_id: string | null;
  /** 125 — deudor de cobranza al que se marcó desde la consola. */
  collection_debtor_id: string | null;
  agent_profile_id: string | null;
  agent_user_id: string | null;
  started_at: string;
  answered_at: string | null;
  ended_at: string | null;
  duration_seconds: number | null;
  end_reason: string | null;
  recording_url: string | null;
  recording_egress_id: string | null;
  transcript: string | null;
  transcript_status: CallTranscriptStatus;
  ai_summary: string | null;
  /** 113 — resultado del cierre y notas del agente. */
  disposition: CallDisposition | null;
  notes: string | null;
  wrap_up_completed_at: string | null;
  activity_id: string | null;
  /** 118 — prioridad en la cola entrante (mayor = más urgente). */
  priority: number;
  /** 119 — habilidades exigidas al entrar (copia de la config). */
  required_skills: string[];
  /** 119 — si el requisito de habilidad ya se levantó. */
  overflowed_at: string | null;
  /** 123 — quién transfirió la llamada por última vez. */
  transfer_from_user_id: string | null;
  /** 123 — desde cuándo está sonando en el agente actual (transferencia). */
  transfer_at: string | null;
  /** 123 — segundos de timbre de esta transferencia. */
  transfer_timeout_seconds: number | null;
  /** 123 — cuántas transferencias lleva la llamada. */
  transfer_count: number;
  /** 123 — momento del último reencolado (devolución a la cola). */
  queued_at: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  /** Hidratado por GET /api/telephony/calls y GET /api/telephony/status. */
  contact?: {
    id: string;
    name: string | null;
    phone: string | null;
  } | null;
  /**
   * Nombre de quien transfirió la llamada (hidratado por el status).
   * Solo tiene sentido cuando `transfer_at` no es nulo.
   */
  transfer_from_name?: string | null;
}

// ------------------------------------------------------------
// Devoluciones de llamadas perdidas (migración 122)
// ------------------------------------------------------------

export type CallbackReason = 'missed' | 'timeout' | 'declined' | 'manual';
export type CallbackStatus = 'pending' | 'in_progress' | 'done' | 'cancelled';

export const CALLBACK_REASONS: { value: CallbackReason; label: string }[] = [
  { value: 'missed', label: 'Llamada perdida' },
  { value: 'timeout', label: 'Timeout de cola' },
  { value: 'declined', label: 'Rechazada por el agente' },
  { value: 'manual', label: 'Registrada a mano' },
];

export const CALLBACK_STATUSES: { value: CallbackStatus; label: string }[] = [
  { value: 'pending', label: 'Pendiente' },
  { value: 'in_progress', label: 'En curso' },
  { value: 'done', label: 'Atendida' },
  { value: 'cancelled', label: 'Cancelada' },
];

export function callbackReasonLabel(value?: string | null): string {
  if (!value) return '';
  return CALLBACK_REASONS.find((r) => r.value === value)?.label ?? value;
}

export function callbackStatusLabel(value?: string | null): string {
  if (!value) return '';
  return CALLBACK_STATUSES.find((s) => s.value === value)?.label ?? value;
}

export function isCallbackReason(value: unknown): value is CallbackReason {
  return (
    typeof value === 'string' &&
    CALLBACK_REASONS.some((reason) => reason.value === value)
  );
}

/**
 * Fila de `callback_requests`. `contact` y `assigned` los hidrata la
 * API; no viven en la tabla.
 */
export interface CallbackRequest {
  id: string;
  account_id: string;
  contact_id: string | null;
  /** E.164. */
  phone: string;
  source_call_id: string | null;
  reason: CallbackReason;
  note: string | null;
  status: CallbackStatus;
  assigned_user_id: string | null;
  claimed_at: string | null;
  completed_at: string | null;
  completed_by: string | null;
  call_session_id: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  contact?: {
    id: string;
    name: string | null;
    phone: string | null;
  } | null;
  /** Nombre del agente asignado (roster del negocio). */
  assigned_name?: string | null;
}

export interface CallEvent {
  id: string;
  account_id: string;
  call_id: string;
  type: string;
  actor_user_id: string | null;
  payload: Record<string, unknown>;
  created_at: string;
}

/** Evaluación de calidad de una llamada (migración 114). */
export interface CallEvaluation {
  id: string;
  account_id: string;
  call_id: string;
  agent_user_id: string | null;
  evaluator_user_id: string;
  score: number;
  criteria: {
    key: string;
    label: string;
    score: number;
    max: number;
  }[];
  comments: string | null;
  created_at: string;
  updated_at: string;
}

/** Evaluación automática con IA de una llamada (migración 115). */
export interface CallAiEvaluation {
  id: string;
  account_id: string;
  call_id: string;
  agent_user_id: string | null;
  score: number;
  criteria: {
    key: string;
    label: string;
    score: number;
    max: number;
  }[];
  provider: string | null;
  model: string | null;
  summary: string | null;
  created_at: string;
  updated_at: string;
}

export function callSessionStatusLabel(value?: string | null): string {
  if (!value) return '';
  return CALL_SESSION_STATUSES.find((s) => s.value === value)?.label ?? value;
}

export function agentStatusLabel(value?: string | null): string {
  if (!value) return '';
  return AGENT_STATUSES.find((s) => s.value === value)?.label ?? value;
}

export function callDispositionLabel(value?: string | null): string {
  if (!value) return '';
  return CALL_DISPOSITIONS.find((d) => d.value === value)?.label ?? value;
}

export function isCallDisposition(value: unknown): value is CallDisposition {
  return (
    typeof value === 'string' &&
    CALL_DISPOSITIONS.some((d) => d.value === value)
  );
}

/**
 * Respuesta de GET /api/telephony/status. La comparten el servidor
 * y el softphone; no contiene secretos.
 */
export interface TelephonyStatus {
  ready: boolean;
  missing: string[];
  migrationMissing: boolean;
  enabled: boolean;
  dialReady: boolean;
  blockReason: string | null;
  trunkConfigured: boolean;
  callerId: string | null;
  recording: {
    serverEnabled: boolean;
    accountEnabled: boolean;
    transcriptionEnabled: boolean;
    publicPlayback: boolean;
  };
  config: TelephonyConfig | null;
  agentStatus: AgentStatus;
  presence: {
    online: boolean;
    stored: 'online' | 'away' | 'offline';
    last_seen_at: string | null;
  };
  activeCall: CallSession | null;
  /** Entrante sonando, sin agente asignado (para contestar/rechazar). */
  incomingCall: CallSession | null;
  /**
   * 116 — máximo de espera en cola del negocio en segundos
   * (`0` = sin límite). Lo usan el softphone y el barrido.
   */
  queueMaxWaitSeconds: number;
  /** Entrantes cerradas por timeout de cola en el último barrido. */
  queueClosed: string[];
  /** 119 — habilidades del agente en este negocio. */
  agentSkills: string[];
  /** 119 — segundos de desbordamiento configurados (0 = sin desbordamiento). */
  skillOverflowSeconds: number;
  /** 119 — entrantes cuyo requisito se levantó en el último barrido. */
  queueOverflowed: string[];
  /** 123 — segundos de timbre de una transferencia. */
  transferRingTimeoutSeconds: number;
  /** 123 — transferencias máximas por llamada (0 = sin límite). */
  maxTransfersPerCall: number;
  /** 123 — llamadas devueltas a la cola por timbre vencido. */
  transferReleased: string[];
}

/** Fila del panel de supervisión (GET /api/telephony/agents). */
export interface TelephonyAgentSupervision {
  user_id: string;
  name: string;
  role: AccountRole;
  presence: 'online' | 'away' | 'offline';
  agent_status: AgentStatus;
  last_seen_at: string | null;
  /** 119 — habilidades del agente en este negocio. */
  skills: string[];
  active_call: {
    id: string;
    direction: CallDirection;
    number: string | null;
    status: CallSessionStatus;
    started_at: string;
    answered_at: string | null;
  } | null;
}

/** Entrante sonando que nadie ha reclamado. */
export interface TelephonyQueueItem {
  id: string;
  from_number: string | null;
  to_number: string | null;
  started_at: string;
  contact_name: string | null;
  /** 119 — requisito de habilidad y si ya se levantó. */
  required_skills: string[];
  overflowed_at: string | null;
  /** 123 — si volvió a la cola, desde cuándo espera. */
  queued_at?: string | null;
}

/** Respuesta de GET /api/telephony/agents (solo admin+). */
export interface TelephonySupervision {
  agents: TelephonyAgentSupervision[];
  queue: TelephonyQueueItem[];
  updated_at: string;
  /** Falta aplicar la 112: no hay tablas de llamadas todavía. */
  migrationMissing: boolean;
}

/** 124 — estado de una llamada en cola frente al SLA de espera. */
export type TelephonyQueueSla = 'none' | 'ok' | 'at_risk' | 'expired';

/** Llamada en cola con su espera medida (GET /api/telephony/operations). */
export interface TelephonyOperationsQueueItem {
  id: string;
  from_number: string | null;
  to_number: string | null;
  started_at: string;
  /** 123 — último reencolado; si existe, la espera se mide desde aquí. */
  queued_at: string | null;
  contact_name: string | null;
  required_skills: string[];
  overflowed_at: string | null;
  priority: number;
  /** Espera al responder; el panel la recalcula con su propio reloj. */
  wait_seconds: number;
  sla: TelephonyQueueSla;
}

/** Agente con tiempos en vivo (GET /api/telephony/operations). */
export interface TelephonyOperationsAgent {
  user_id: string;
  name: string;
  role: AccountRole;
  presence: 'online' | 'away' | 'offline';
  agent_status: AgentStatus;
  last_seen_at: string | null;
  skills: string[];
  active_call: TelephonyAgentSupervision['active_call'];
  /** 120 — desde cuándo está en el estado actual (null sin bitácora). */
  status_changed_at: string | null;
  /** 120 — motivo de la pausa actual. */
  status_reason: string | null;
  /** 123 — tiene una transferencia esperando respuesta. */
  transfer_pending: boolean;
}

/** Transferencia sin aceptar (GET /api/telephony/operations). */
export interface TelephonyPendingTransfer {
  call_id: string;
  from_user_id: string | null;
  from_name: string | null;
  to_user_id: string;
  to_name: string;
  number: string | null;
  contact_name: string | null;
  transfer_at: string;
  timeout_seconds: number;
  transfer_count: number;
}

/** Respuesta de GET /api/telephony/operations (solo admin+). */
export interface TelephonyOperations {
  agents: TelephonyOperationsAgent[];
  queue: TelephonyOperationsQueueItem[];
  transfers: TelephonyPendingTransfer[];
  queueMaxWaitSeconds: number;
  slaAtRiskRatio: number;
  longBreakSeconds: number;
  longWrapUpSeconds: number;
  /** 120 — sin bitácora no se puede medir el tiempo en estado. */
  statusLogMissing: boolean;
  updated_at: string;
  migrationMissing: boolean;
}

/** Agente al que se puede transferir una llamada (migración 123). */
export interface TelephonyTransferTarget {
  user_id: string;
  name: string;
  role: AccountRole;
  agent_status: AgentStatus;
  presence: 'online' | 'away' | 'offline';
  skills: string[];
  /** Ya tiene una llamada sonando o en curso. */
  busy: boolean;
  /** Motivo por el que no puede recibirla; `null` = disponible. */
  blockReason: string | null;
}

/** Respuesta de GET /api/telephony/transfer-targets (agente+). */
export interface TelephonyTransferTargets {
  targets: TelephonyTransferTarget[];
  migrationMissing: boolean;
}

/** Turno semanal recurrente de un agente (migración 120, WEM). */
export interface AgentShift {
  id: string;
  account_id: string;
  user_id: string;
  /** 0 = domingo … 6 = sábado, en hora de Venezuela. */
  weekday: number;
  /** `HH:MM:SS` en hora local. */
  start_time: string;
  end_time: string;
  /** Ventana de pausa planificada (121), `null` si no tiene. */
  break_start: string | null;
  break_end: string | null;
  break_label: string | null;
  label: string | null;
  created_at: string;
  updated_at: string;
}

/** Fila de GET /api/telephony/adherence (migración 120, WEM). */
export interface TelephonyAdherenceRow {
  user_id: string;
  name: string;
  role: AccountRole;
  scheduledSeconds: number;
  loggedSeconds: number;
  workSeconds: number;
  availableSeconds: number;
  breakSeconds: number;
  scheduledBreakSeconds: number;
  breakInsideSeconds: number;
  breakOutsideSeconds: number;
  breakCount: number;
  talkSeconds: number;
  adherence: number | null;
  breakAdherence: number | null;
  occupancy: number | null;
  shifts: AgentShift[];
}

/** Campaña saliente (migraciones 117 y 124). */
export type OutboundCampaignStatus = 'active' | 'paused' | 'completed';

export interface OutboundCampaign {
  id: string;
  account_id: string;
  name: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  /** 124 — active = en trabajo; paused = detenida por admin. */
  status: OutboundCampaignStatus;
  /** 124 — intentos permitidos por contacto (1–10). */
  max_attempts: number;
  completed_at: string | null;
}

/** Estado de un contacto dentro de la cola de la campaña. */
export type OutboundCampaignContactStatus =
  | 'pending'
  | 'dialing'
  | 'called'
  | 'exhausted';

/** Resultado del último intento (124). */
export type CampaignAttemptOutcome =
  | 'answered'
  | 'missed'
  | 'failed'
  | 'cancelled'
  | 'unknown';

/** Contacto dentro de una campaña saliente. */
export interface OutboundCampaignContact {
  id: string;
  campaign_id: string;
  contact_id: string;
  status: OutboundCampaignContactStatus;
  called_at: string | null;
  call_session_id: string | null;
  /** 124 — intentos realizados. */
  attempts: number;
  last_attempt_at: string | null;
  last_outcome: CampaignAttemptOutcome | null;
  last_call_id: string | null;
  /** 124 — agente que tiene la reserva (while `dialing`). */
  assigned_user_id: string | null;
  reserved_until: string | null;
  /** Hidratado por GET /api/telephony/campaigns. */
  contact_name?: string | null;
  contact_phone?: string | null;
}

/** Campaña con sus contactos (GET /api/telephony/campaigns). */
export interface OutboundCampaignDetail extends OutboundCampaign {
  contacts: OutboundCampaignContact[];
}

/** Etiquetas de conveniencia. */
export function activityTypeLabel(value?: string | null): string {
  if (!value) return '';
  return ACTIVITY_TYPES.find((t) => t.value === value)?.label ?? value;
}
export function activityStatusLabel(value?: string | null): string {
  if (!value) return '';
  return ACTIVITY_STATUSES.find((s) => s.value === value)?.label ?? value;
}
export function activityPriorityLabel(value?: string | null): string {
  if (!value) return '';
  return ACTIVITY_PRIORITIES.find((p) => p.value === value)?.label ?? value;
}

export interface Activity {
  id: string;
  /** Tenancy key — NOT NULL. */
  account_id: string;
  /** Autor original (auditoría). Nunca se usa para aislamiento. */
  user_id: string;
  /** Agente responsable (profiles.id). */
  assigned_to?: string | null;
  type: ActivityType;
  subject: string;
  description?: string | null;
  due_at?: string | null;
  duration_minutes?: number | null;
  status: ActivityStatus;
  priority: ActivityPriority;
  outcome?: string | null;
  /** Dirección de la llamada (solo cuando type = 'call'). */
  call_direction?: CallDirection | null;
  /** Resultado de la llamada (solo cuando type = 'call'). */
  call_result?: CallResult | null;
  completed_at?: string | null;
  contact_id?: string | null;
  lead_id?: string | null;
  organization_id?: string | null;
  deal_id?: string | null;
  created_at: string;
  updated_at: string;
  /** Hidratados por consultas con embeds. */
  assignee?: Profile;
  contact?: Contact;
  lead?: Lead;
  organization?: Organization;
  deal?: Deal;
}

// ============================================================
// Notes / Notas internas (migration 034)
// ============================================================

/** Entidad vinculable a una nota interna. */
export type NoteEntityType = 'contact' | 'lead' | 'organization' | 'deal';

export const NOTE_ENTITY_TYPES: { value: NoteEntityType; label: string }[] = [
  { value: 'contact', label: 'Contacto' },
  { value: 'lead', label: 'Lead' },
  { value: 'organization', label: 'Empresa' },
  { value: 'deal', label: 'Oferta' },
];

export function noteEntityTypeLabel(value?: string | null): string {
  if (!value) return '';
  return NOTE_ENTITY_TYPES.find((t) => t.value === value)?.label ?? value;
}

export interface Note {
  id: string;
  /** Tenancy key — NOT NULL. */
  account_id: string;
  /** Autor de la nota (auth.users.id = profiles.user_id). */
  user_id: string;
  body: string;
  /** Las notas fijadas se muestran primero. */
  pinned: boolean;
  contact_id?: string | null;
  lead_id?: string | null;
  organization_id?: string | null;
  deal_id?: string | null;
  created_at: string;
  updated_at: string;
  /** Hidratados por consultas con embeds / mapas. */
  author?: Profile;
  contact?: Contact;
  lead?: Lead;
  organization?: Organization;
  deal?: Deal;
}

// ============================================================
// Attachments / Adjuntos (migration 035)
// ============================================================

export interface Attachment {
  id: string;
  /** Tenancy key — NOT NULL. */
  account_id: string;
  /** Quién subió el archivo (auth.users.id = profiles.user_id). */
  user_id: string;
  /** Nombre original mostrado al usuario. */
  file_name: string;
  /** Ruta del objeto en el bucket `attachments` (account-scoped). */
  file_path: string;
  file_size?: number | null;
  mime_type?: string | null;
  contact_id?: string | null;
  lead_id?: string | null;
  organization_id?: string | null;
  deal_id?: string | null;
  activity_id?: string | null;
  created_at: string;
  updated_at: string;
  /** Hidratados por consultas con embeds. */
  contact?: Contact;
  lead?: Lead;
  organization?: Organization;
  deal?: Deal;
  activity?: Activity;
}

// ============================================================
// Spaces / Espacios de trabajo (migration 036)
// ============================================================

/** Entidad vinculable a un espacio de trabajo. */
export type SpaceEntityType = 'contact' | 'lead' | 'organization' | 'deal';

export const SPACE_ENTITY_TYPES: { value: SpaceEntityType; label: string }[] = [
  { value: 'contact', label: 'Contacto' },
  { value: 'lead', label: 'Lead' },
  { value: 'organization', label: 'Empresa' },
  { value: 'deal', label: 'Oferta' },
];

export interface Space {
  id: string;
  /** Tenancy key — NOT NULL. */
  account_id: string;
  name: string;
  description?: string | null;
  /** Token de color de la paleta (ver `@/lib/spaces/colors`). */
  color: string;
  /** Autor (auth.users.id = profiles.user_id). */
  created_by: string;
  created_at: string;
  updated_at: string;
  /** Hidratados por consultas agregadas. */
  member_count?: number;
  record_count?: number;
}

export interface SpaceMember {
  space_id: string;
  account_id: string;
  /** auth.users.id = profiles.user_id. */
  user_id: string;
  created_at: string;
  /** Hidratado con un mapa de perfiles. */
  profile?: Profile;
}

export interface SpaceRecord {
  id: string;
  space_id: string;
  account_id: string;
  entity_type: SpaceEntityType;
  entity_id: string;
  added_by?: string | null;
  created_at: string;
}

// ============================================================
// Receivables / Cobranza (migration 037)
// ============================================================

export type ReceivableStatus = 'pending' | 'partial' | 'paid' | 'cancelled';

/** Estado de cuenta por cobrar — valor almacenado + etiqueta legible. */
export const RECEIVABLE_STATUSES: { value: ReceivableStatus; label: string }[] = [
  { value: 'pending', label: 'Pendiente' },
  { value: 'partial', label: 'Parcial' },
  { value: 'paid', label: 'Pagada' },
  { value: 'cancelled', label: 'Anulada' },
];

/** Etiqueta legible para un estado de cobranza. */
export function receivableStatusLabel(value?: string | null): string {
  if (!value) return '';
  return RECEIVABLE_STATUSES.find((s) => s.value === value)?.label ?? value;
}

export type PaymentMethod = 'cash' | 'transfer' | 'card' | 'check' | 'other';

/** Método de pago — valor almacenado + etiqueta legible. */
export const PAYMENT_METHODS: { value: PaymentMethod; label: string }[] = [
  { value: 'cash', label: 'Efectivo' },
  { value: 'transfer', label: 'Transferencia' },
  { value: 'card', label: 'Tarjeta' },
  { value: 'check', label: 'Cheque' },
  { value: 'other', label: 'Otro' },
];

/** Etiqueta legible para un método de pago. */
export function paymentMethodLabel(value?: string | null): string {
  if (!value) return '';
  return PAYMENT_METHODS.find((m) => m.value === value)?.label ?? value;
}

/** Abono registrado contra una cuenta por cobrar. */
export interface ReceivablePayment {
  id: string;
  receivable_id: string;
  account_id: string;
  amount: number;
  paid_at: string;
  method?: PaymentMethod | null;
  reference?: string | null;
  notes?: string | null;
  created_by?: string | null;
  created_at: string;
}

/** Cuenta por cobrar (factura / importe adeudado). */
export interface Receivable {
  id: string;
  /** Tenancy key — NOT NULL. */
  account_id: string;
  /** Vínculos opcionales (historial preservado al borrar el registro). */
  contact_id?: string | null;
  organization_id?: string | null;
  deal_id?: string | null;
  concept: string;
  amount: number;
  /** ISO-4217. */
  currency: string;
  due_date?: string | null;
  /** pending | partial | paid los mantiene la BD; cancelled es manual. */
  status: ReceivableStatus;
  notes?: string | null;
  created_by?: string | null;
  created_at: string;
  updated_at: string;
  /** Hidratados por consultas que embeben las relaciones. */
  contact?: Contact;
  organization?: Organization;
  /** Abonos embebidos (`receivable_payments(*)`). */
  payments?: ReceivablePayment[];
}

// ============================================================
// Internal chat / Chat interno (migration 038)
// ============================================================

export interface ChatChannel {
  id: string;
  /** Tenancy key — NOT NULL. */
  account_id: string;
  name: string;
  description?: string | null;
  /** Reservado para mensajes directos 1:1. */
  is_direct: boolean;
  created_by?: string | null;
  created_at: string;
  updated_at: string;
  /** Hidratado por consultas agregadas (`chat_channel_members(count)`). */
  member_count?: number;
}

export interface ChatChannelMember {
  channel_id: string;
  account_id: string;
  /** auth.users.id = profiles.user_id. */
  user_id: string;
  last_read_at?: string | null;
  created_at: string;
  /** Hidratado con un mapa de perfiles. */
  profile?: Profile;
}

export interface ChatMessage {
  id: string;
  channel_id: string;
  account_id: string;
  /** auth.users.id = profiles.user_id. */
  sender_id: string;
  body: string;
  edited_at?: string | null;
  created_at: string;
  /** Hidratado con un mapa de perfiles. */
  sender?: Profile;
}

export interface Tag {
  id: string;
  user_id: string;
  name: string;
  color: string;
  created_at: string;
}

export interface ContactTag {
  id: string;
  contact_id: string;
  tag_id: string;
}

export interface CustomField {
  id: string;
  user_id: string;
  /** Tenancy key — NOT NULL since migration 017. */
  account_id: string;
  field_name: string;
  field_type: string;
  field_options?: Record<string, unknown>;
  created_at: string;
}

export interface ContactCustomValue {
  id: string;
  contact_id: string;
  custom_field_id: string;
  value?: string;
}

export interface ContactNote {
  id: string;
  contact_id: string;
  user_id: string;
  note_text: string;
  created_at: string;
}

/**
 * Estados de una conversación ATC (migración 150).
 *
 * `closed` es el estado final y se muestra como "Resuelto": las
 * métricas existentes ya cuentan cierres con `closed_at`, así que no
 * se renombra en la base para no romper reportes.
 */
export type ConversationStatus =
  | 'open'
  | 'pending'
  | 'escalated'
  | 'snoozed'
  | 'closed';

export interface Conversation {
  id: string;
  user_id: string;
  contact_id: string;
  status: ConversationStatus;
  assigned_agent_id?: string;
  /** Canal del hilo (migration 047). 'whatsapp' por defecto; también
   *  'sms'/'instagram'/'facebook'/'tiktok' según el medio real. */
  channel?: MessageChannel;
  /** ID del usuario en el canal externo (teléfono E.164, IG/FB scoped
   *  ID, jid de TikTok...) — la clave para reencontrar el hilo. */
  external_contact_id?: string | null;
  /** 067 — la línea de WhatsApp por la que entró el hilo (y por la que
   *  se responde). NULL en hilos de otros canales o si la línea se
   *  desconectó (entonces se responde por la de por defecto). */
  whatsapp_config_id?: string | null;
  last_message_text?: string;
  last_message_at?: string;
  unread_count: number;
  created_at: string;
  updated_at: string;
  contact?: Contact;
  /** 150 — marcas de tiempo del flujo ATC. */
  escalated_at?: string | null;
  snoozed_until?: string | null;
  first_human_reply_at?: string | null;
  reopened_at?: string | null;
  last_closed_at?: string | null;
  reopen_count?: number;
  /** 150 — motivo/fallo tipificado del catálogo `atc_issue_codes`. */
  issue_code?: string | null;
}

// ============================================================
// Notifications (migration 027)
// ============================================================

export type NotificationType =
  | 'conversation_assigned'
  | 'collection_call_booked'
  | 'ai_handoff';

export interface Notification {
  id: string;
  account_id: string;
  /** Recipient — the agent this notification is for. */
  user_id: string;
  type: NotificationType;
  conversation_id?: string;
  contact_id?: string;
  /** Who triggered it. Null when an automation/system assigned it. */
  actor_user_id?: string;
  title: string;
  body?: string;
  read_at?: string;
  created_at: string;
}

export type SenderType = 'customer' | 'agent' | 'bot';
export type ContentType =
  | 'text'
  | 'image'
  | 'document'
  | 'audio'
  | 'video'
  | 'location'
  | 'template'
  /** Customer tapped a reply button or list row on a message we sent. */
  | 'interactive';
export type MessageStatus = 'sending' | 'sent' | 'delivered' | 'read' | 'failed';

/**
 * Canal de origen/destino de un mensaje. `whatsapp` agrupa la Meta
 * Cloud API y Evolution (WhatsApp no oficial). El resto son canales
 * que se irán habilitando por integración; el desglose de métricas ya
 * los contempla para que aparezcan en cuanto generen tráfico.
 */
export type MessageChannel =
  | 'whatsapp'
  | 'sms'
  | 'instagram'
  | 'facebook'
  | 'tiktok'
  | 'telegram'
  | 'email'
  | 'webchat';

export interface Message {
  id: string;
  conversation_id: string;
  sender_type: SenderType;
  sender_id?: string;
  channel?: MessageChannel;
  content_type: ContentType;
  content_text?: string;
  media_url?: string;
  template_name?: string;
  message_id?: string;
  status: MessageStatus;
  created_at: string;
  reply_to_message_id?: string;
  /**
   * Only set when `content_type === 'interactive'` — the stable id of
   * the button or list row the customer tapped. The Flows engine uses
   * this to route the next node; the inbox bubble uses it as a styling
   * cue (renders with a "↩ button reply" affordance).
   */
  interactive_reply_id?: string;
}

export type ReactionActor = 'customer' | 'agent';

export interface MessageReaction {
  id: string;
  message_id: string;
  conversation_id: string;
  actor_type: ReactionActor;
  actor_id?: string;
  emoji: string;
  created_at: string;
}

export interface WhatsAppConfig {
  id: string;
  /** NULL since 067 if the user who connected the line was deleted. */
  user_id: string | null;
  /** 067 — the business can have several lines. */
  account_id?: string;
  /** Visible name of the line ("Ventas", "Soporte"…). */
  label?: string | null;
  /** The line used when a thread doesn't name one. One per business. */
  is_default?: boolean;
  phone_number_id: string;
  waba_id?: string;
  access_token: string;
  verify_token?: string;
  status: 'connected' | 'disconnected';
  connected_at?: string;
  /**
   * Set when POST /{phone_number_id}/register last succeeded. NULL
   * means the number was saved but never actually subscribed for
   * webhooks on Meta's side — inbound events will be silently lost.
   */
  registered_at?: string;
  /** Set when POST /{waba_id}/subscribed_apps last succeeded. */
  subscribed_apps_at?: string;
  /** Last error from /register; cleared on success. */
  last_registration_error?: string;
}

// Raw Meta status enum. We persist this verbatim from Meta (sync + webhook)
// rather than collapsing to a local TitleCase set — distinctions like
// PAUSED vs DISABLED vs IN_APPEAL drive the edit/resubmit/delete flows.
// DRAFT is the local-only state before the row is submitted to Meta.
export type MessageTemplateStatus =
  | 'DRAFT'
  | 'PENDING'
  | 'APPROVED'
  | 'REJECTED'
  | 'PAUSED'
  | 'DISABLED'
  | 'IN_APPEAL'
  | 'PENDING_DELETION';

export type TemplateButton =
  | { type: 'QUICK_REPLY'; text: string }
  | { type: 'URL'; text: string; url: string; example?: string }
  | { type: 'PHONE_NUMBER'; text: string; phone_number: string }
  | { type: 'COPY_CODE'; text: string; example: string };

export interface TemplateSampleValues {
  body?: string[];
  header?: string[];
}

export interface MessageTemplate {
  id: string;
  user_id: string;
  name: string;
  category: 'Marketing' | 'Utility' | 'Authentication';
  language?: string;
  header_type?: 'text' | 'image' | 'video' | 'document';
  header_content?: string;
  header_handle?: string;
  header_media_url?: string;
  body_text: string;
  footer_text?: string;
  buttons?: TemplateButton[];
  sample_values?: TemplateSampleValues;
  status?: MessageTemplateStatus;
  meta_template_id?: string;
  rejection_reason?: string;
  quality_score?: 'GREEN' | 'YELLOW' | 'RED';
  submission_error?: string;
  last_submitted_at?: string;
  created_at: string;
}

export interface Pipeline {
  id: string;
  user_id: string;
  name: string;
  created_at: string;
}

export interface PipelineStage {
  id: string;
  pipeline_id: string;
  name: string;
  position: number;
  color: string;
  created_at: string;
}

export type DealStatus = 'open' | 'won' | 'lost';

export interface Deal {
  id: string;
  user_id: string;
  pipeline_id: string;
  stage_id: string;
  /**
   * Nullable after migration 004 — becomes NULL when the referenced
   * contact is deleted (ON DELETE SET NULL). History preserved.
   */
  contact_id: string | null;
  conversation_id?: string;
  assigned_to?: string;
  title: string;
  value: number;
  currency?: string;
  /** Producto / servicio de la oferta (migration 053). */
  product?: string;
  notes?: string;
  expected_close_date?: string;
  status?: DealStatus;
  /** Momento del cierre (migration 053) — ganada/perdida. */
  closed_at?: string | null;
  created_at: string;
  updated_at?: string;
  contact?: Contact;
  stage?: PipelineStage;
  assignee?: Profile;
}

export type BroadcastStatus = 'draft' | 'scheduled' | 'sending' | 'sent' | 'failed';
export type RecipientStatus = 'pending' | 'sent' | 'delivered' | 'read' | 'replied' | 'failed';

export interface Broadcast {
  id: string;
  user_id: string;
  name: string;
  template_name: string;
  template_language: string;
  template_variables?: Record<string, unknown>;
  audience_filter?: Record<string, unknown>;
  scheduled_at?: string;
  /** URL de medios del encabezado, persistida para el envío programado. */
  header_media_url?: string | null;
  status: BroadcastStatus;
  total_recipients: number;
  sent_count: number;
  delivered_count: number;
  read_count: number;
  replied_count: number;
  failed_count: number;
  created_at: string;
}

export interface BroadcastRecipient {
  id: string;
  broadcast_id: string;
  /**
   * Nullable after migration 004 — becomes NULL when the referenced
   * contact is deleted (ON DELETE SET NULL). History preserved; the
   * UI renders "Unknown" for orphaned rows.
   */
  contact_id: string | null;
  status: RecipientStatus;
  sent_at?: string;
  delivered_at?: string;
  read_at?: string;
  replied_at?: string;
  error_message?: string;
  /**
   * Meta's message id, persisted when the broadcast send succeeds so
   * the webhook can mirror status updates back onto the recipient row.
   * Added in migration 003.
   */
  whatsapp_message_id?: string;
  created_at: string;
  contact?: Contact;
}

// ============================================================
// Automations (migration 006)
// ============================================================

export type AutomationTriggerType =
  | 'new_message_received'
  | 'first_inbound_message'
  | 'keyword_match'
  | 'new_contact_created'
  | 'conversation_assigned'
  | 'tag_added'
  | 'time_based';

export type AutomationStepType =
  | 'send_message'
  | 'send_template'
  | 'add_tag'
  | 'remove_tag'
  | 'assign_conversation'
  | 'update_contact_field'
  | 'create_deal'
  | 'wait'
  | 'condition'
  | 'send_webhook'
  | 'close_conversation';

export type AutomationLogStatus = 'success' | 'partial' | 'failed';

export interface KeywordMatchTriggerConfig {
  keywords: string[];
  match_type: 'exact' | 'contains';
  case_sensitive?: boolean;
}

export interface TagTriggerConfig {
  tag_id: string;
}

export interface TimeBasedTriggerConfig {
  /** Cron expression or simple HH:mm string; engine can accept either. */
  schedule: string;
  timezone?: string;
}

export type AutomationTriggerConfig =
  | Record<string, never>
  | KeywordMatchTriggerConfig
  | TagTriggerConfig
  | TimeBasedTriggerConfig
  | Record<string, unknown>;

export interface SendMessageStepConfig {
  text: string;
}

export interface SendTemplateStepConfig {
  template_name: string;
  language?: string;
  variables?: Record<string, string>;
}

export interface TagStepConfig {
  tag_id: string;
}

export interface AssignConversationStepConfig {
  mode: 'specific' | 'round_robin';
  agent_id?: string;
}

export interface UpdateContactFieldStepConfig {
  /**
   * Either a built-in contact column (`name` | `email` | `company`) or a
   * custom field encoded as `custom:<custom_field_id>`. The `custom:` prefix
   * is how the engine distinguishes a `contact_custom_values` write from a
   * direct `contacts` column update. Older configs store the bare column name,
   * so this stays backward compatible.
   */
  field: string;
  /** Supports `{{ vars.* }}` / `{{ message.text }}` interpolation at runtime. */
  value: string;
}

export interface CreateDealStepConfig {
  pipeline_id: string;
  stage_id: string;
  title: string;
  value?: number;
}

export interface WaitStepConfig {
  amount: number;
  unit: 'minutes' | 'hours' | 'days';
}

export type ConditionSubject =
  | 'contact_field'
  | 'tag_presence'
  | 'message_content'
  | 'time_of_day';

export interface ConditionStepConfig {
  subject: ConditionSubject;
  /** e.g. field name, tag id, substring, or "HH:mm-HH:mm" depending on subject */
  operand?: string;
  /** For contact_field equals / message_content contains — comparison value */
  value?: string;
}

export interface SendWebhookStepConfig {
  url: string;
  headers?: Record<string, string>;
  body_template?: string;
}

export type AutomationStepConfig =
  | SendMessageStepConfig
  | SendTemplateStepConfig
  | TagStepConfig
  | AssignConversationStepConfig
  | UpdateContactFieldStepConfig
  | CreateDealStepConfig
  | WaitStepConfig
  | ConditionStepConfig
  | SendWebhookStepConfig
  | Record<string, never>
  | Record<string, unknown>;

export interface Automation {
  id: string;
  /** Account tenancy key — every automation belongs to one account
   *  (migration 017 made the column NOT NULL). The engine looks up
   *  active automations by this field on inbound webhook events. */
  account_id: string;
  /** Original author. Used for log audit + outbound message
   *  sender-of-record, never for tenancy isolation. */
  user_id: string;
  name: string;
  description?: string;
  trigger_type: AutomationTriggerType;
  trigger_config: AutomationTriggerConfig;
  is_active: boolean;
  execution_count: number;
  last_executed_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface AutomationStep {
  id: string;
  automation_id: string;
  parent_step_id?: string | null;
  branch?: 'yes' | 'no' | null;
  step_type: AutomationStepType;
  step_config: AutomationStepConfig;
  position: number;
  created_at: string;
}

export interface AutomationLogStepResult {
  step_id: string;
  step_type: AutomationStepType;
  status: 'success' | 'skipped' | 'failed';
  detail?: string;
}

export interface AutomationLog {
  id: string;
  automation_id: string;
  user_id: string;
  contact_id: string | null;
  trigger_event: string;
  steps_executed: AutomationLogStepResult[];
  status: AutomationLogStatus;
  error_message?: string | null;
  created_at: string;
  contact?: Contact;
}

// ============================================================
// Webchat / Widget público (migration 039) — módulo 2.6
// ============================================================

export type WebchatPosition = 'bottom-right' | 'bottom-left';

/** Configuración por cuenta del widget público de webchat. */
export interface WebchatConfig {
  id: string;
  account_id: string;
  created_by?: string | null;
  enabled: boolean;
  /** Token público usado en la URL del widget. */
  token: string;
  title: string;
  welcome_message?: string | null;
  color: string;
  button_text: string;
  position: WebchatPosition;
  created_at: string;
  updated_at: string;
}

/** Payload público que devuelve el widget (sin datos sensibles). */
export interface WebchatPublicConfig {
  title: string;
  welcome_message?: string | null;
  color: string;
  button_text: string;
  position: WebchatPosition;
  enabled: boolean;
}

// ============================================================
// Auditoría empresarial (migration 041)
// ============================================================

export type AuditOperation = 'INSERT' | 'UPDATE' | 'DELETE';

// ============================================================
// Segmentación (migration 042)
// ============================================================

export type SegmentEntity = 'contacts' | 'leads';

export type SegmentOperator =
  | 'equals'
  | 'not_equals'
  | 'contains'
  | 'starts_with'
  | 'gt'
  | 'lt'
  | 'is_set'
  | 'is_not_set';

/** Una condición del segmento. `value` se omite en is_set/is_not_set. */
export interface SegmentRule {
  field: string;
  operator: SegmentOperator;
  value?: string;
}

/** Segmento dinámico guardado (se evalúa al consultarlo). */
export interface Segment {
  id: string;
  account_id: string;
  created_by: string | null;
  name: string;
  description: string | null;
  entity: SegmentEntity;
  rules: SegmentRule[];
  created_at: string;
  updated_at: string;
}

/** Entrada de la bitácora de auditoría (append-only, por cuenta). */
export interface AuditLog {
  id: string;
  account_id: string;
  actor_id: string | null;
  actor_email: string | null;
  table_name: string;
  operation: AuditOperation;
  record_id: string | null;
  changes: {
    before?: Record<string, unknown>;
    after?: Record<string, unknown>;
  } | null;
  created_at: string;
}

// ============================================================
// Canales omnicanal (migration 044)
// ============================================================

export type ChannelType =
  | 'evolution'
  | 'chatwoot'
  | 'instagram'
  | 'facebook'
  | 'tiktok';

/** Config de Evolution API (WhatsApp no oficial). El api_key NUNCA se devuelve. */
export interface EvolutionChannelConfig {
  base_url: string;
  instance: string;
  /** Cifrado en reposo; write-only desde el cliente. */
  api_key?: string;
}

/** Config de Chatwoot. El api_token NUNCA se devuelve. */
export interface ChatwootChannelConfig {
  base_url: string;
  account_id: string;
  /** Cifrado en reposo; write-only desde el cliente. */
  api_token?: string;
}

/**
 * Config de un canal de Meta (Instagram Direct / Facebook Messenger).
 * El `access_token` y el `app_secret` se guardan cifrados y NUNCA se
 * devuelven; `verify_token` es público porque hay que copiarlo en el
 * panel de la app de Meta al configurar el webhook.
 */
export interface MetaChannelConfig {
  /** Id de la página de Facebook (Messenger) o página enlazada (Instagram). */
  page_id: string;
  /** Token que Meta enviará en la verificación del webhook. */
  verify_token: string;
  /** Token de acceso de página/System User. Cifrado; write-only. */
  access_token?: string;
  /** App Secret de la app de Meta, para validar la firma del webhook. Cifrado; write-only. */
  app_secret?: string;
}

/**
 * Vista pública de un canal: `config` lleva los campos no secretos y
 * banderas `has_*` que indican si hay un secreto guardado, sin exponerlo.
 */
export interface ChannelConfig {
  id: string;
  account_id: string;
  channel: ChannelType;
  config: Record<string, unknown>;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

// ============================================================
// Cobranza (migraciones 073-078)
// ============================================================
export * from './collections';
