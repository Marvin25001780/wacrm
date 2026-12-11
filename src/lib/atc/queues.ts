// ============================================================
// Colas y escalamientos de ATC (migración 151).
//
// Tipos y etiquetas compartidos por el centro ATC, la bandeja y la
// pantalla de colas. La validación real del formulario vive en la
// base (`atc_escalate_conversation`); aquí solo se describe para
// pintarlo y para dar mensajes claros antes de enviar.
// ============================================================

export type AtcQueueKind =
  'n1' | 'payments' | 'n2' | 'qa' | 'supervision' | 'other';

export interface AtcQueue {
  id: string;
  account_id: string;
  code: string;
  name: string;
  description: string | null;
  kind: AtcQueueKind;
  color: string;
  group_id: string | null;
  active: boolean;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface AtcEscalation {
  id: string;
  account_id: string;
  conversation_id: string | null;
  ticket_id: string | null;
  from_queue_id: string | null;
  to_queue_id: string;
  form_id: string | null;
  form_data: Record<string, unknown>;
  note: string | null;
  status: 'pending' | 'accepted' | 'returned' | 'cancelled';
  created_by: string | null;
  accepted_by: string | null;
  accepted_at: string | null;
  returned_by: string | null;
  returned_at: string | null;
  return_reason: string | null;
  created_at: string;
  updated_at: string;
}

export type AtcFormFieldType =
  'text' | 'textarea' | 'number' | 'date' | 'select';

export interface AtcFormField {
  key: string;
  label: string;
  type: AtcFormFieldType;
  required: boolean;
  options?: string[];
}

export const ATC_QUEUE_KINDS: { value: AtcQueueKind; label: string }[] = [
  { value: 'n1', label: 'Atención N1' },
  { value: 'payments', label: 'Validación de pagos' },
  { value: 'n2', label: 'Soporte N2' },
  { value: 'qa', label: 'Calidad / QA' },
  { value: 'supervision', label: 'Supervisión' },
  { value: 'other', label: 'Otra cola' },
];

export function atcQueueKindLabel(kind: AtcQueueKind | string | null): string {
  return (
    ATC_QUEUE_KINDS.find((item) => item.value === kind)?.label ?? 'Otra cola'
  );
}

/**
 * Normaliza el JSONB `fields` de `atc_escalation_forms`. Tolera filas
 * viejas o mal formadas: un campo sin `key` o con un tipo desconocido
 * se descarta en vez de romper el diálogo.
 */
export function parseAtcFormFields(value: unknown): AtcFormField[] {
  if (!Array.isArray(value)) return [];

  const validTypes: AtcFormFieldType[] = [
    'text',
    'textarea',
    'number',
    'date',
    'select',
  ];

  return value.flatMap((raw) => {
    if (!raw || typeof raw !== 'object') return [];
    const item = raw as Record<string, unknown>;
    const key = String(item.key ?? '').trim();
    if (!key) return [];

    const rawType = String(item.type ?? 'text');
    const type = (validTypes as string[]).includes(rawType)
      ? (rawType as AtcFormFieldType)
      : 'text';

    const options = Array.isArray(item.options)
      ? item.options.map((option) => String(option))
      : undefined;

    return [
      {
        key,
        label: String(item.label ?? key).trim() || key,
        type,
        required: item.required === true,
        options,
      },
    ];
  });
}

/** Motivo de devolución mínima que exige la RPC (5 caracteres). */
export const ATC_RETURN_REASON_MIN = 5;
