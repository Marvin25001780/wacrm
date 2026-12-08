/**
 * Agenda de cobranza — tipos y formato.
 *
 * La base decide qué turnos existen (horario del negocio, agenda del
 * gestor, anticipación mínima). Aquí solo se agrupan para pintarlos y
 * se valida la nota que escribe el deudor.
 */

export type CollectionCallBookingStatus =
  | "booked"
  | "completed"
  | "no_show"
  | "cancelled";

/** Cita tal como la devuelve la RPC; nunca incluye datos del deudor. */
export interface PortalBooking {
  id: string;
  booking_code: string;
  scheduled_at: string;
  duration_minutes: number;
  status: CollectionCallBookingStatus;
  note: string | null;
  collector_name: string | null;
  timezone: string;
}

/** Turno ofrecido por `collection_portal_booking_options`. */
export interface BookingSlot {
  /** Instante exacto en ISO 8601. */
  at: string;
  /** Fecha local del negocio (YYYY-MM-DD). */
  date: string;
  /** Hora local del negocio (HH:MM). */
  time: string;
}

export interface BookingDay {
  date: string;
  slots: BookingSlot[];
}

export interface PortalBookingOptions {
  ok: true;
  enabled: boolean;
  timezone: string;
  slots: BookingSlot[];
  booking: PortalBooking | null;
}

export const BOOKING_NOTE_MAX_LENGTH = 500;

/** La nota es opcional: vacía es válida. */
export function bookingNoteError(value: string): string | null {
  const note = value.replace(/\s+/g, " ").trim();
  if (note.length > BOOKING_NOTE_MAX_LENGTH) {
    return `La nota no puede superar ${BOOKING_NOTE_MAX_LENGTH} caracteres.`;
  }
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(note)) {
    return "La nota contiene caracteres no válidos.";
  }
  return null;
}

/** Agrupa una lista plana de turnos por fecha, conservando el orden. */
export function groupBookingSlots(slots: BookingSlot[]): BookingDay[] {
  const days: BookingDay[] = [];
  for (const slot of slots) {
    const last = days[days.length - 1];
    if (last && last.date === slot.date) {
      last.slots.push(slot);
    } else {
      days.push({ date: slot.date, slots: [slot] });
    }
  }
  return days;
}

const STATUS_LABELS: Record<CollectionCallBookingStatus, string> = {
  booked: "Agendada",
  completed: "Cumplida",
  no_show: "No asistió",
  cancelled: "Cancelada",
};

export function bookingStatusLabel(
  status: CollectionCallBookingStatus
): string {
  return STATUS_LABELS[status] ?? status;
}

/** "lun 8 dic" a partir de la fecha local del negocio. */
export function formatBookingDay(dateIso: string): string {
  const [year, month, day] = dateIso.slice(0, 10).split("-").map(Number);
  if (!year || !month || !day) return dateIso;
  return new Intl.DateTimeFormat("es-VE", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, month - 1, day, 12)));
}

/** Fecha y hora completas en la zona del negocio. */
export function formatBookingWhen(iso: string, timezone: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat("es-VE", {
    timeZone: timezone,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

/** Solo la hora del turno, en la zona del negocio. */
export function formatBookingTime(iso: string, timezone: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat("es-VE", {
    timeZone: timezone,
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

/**
 * Fecha local del negocio (YYYY-MM-DD) a la que cae un instante.
 * Sirve para agrupar citas por día sin que la zona del navegador
 * corra la fecha.
 */
export function bookingDateKey(iso: string, timezone: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso.slice(0, 10);
  // en-CA produce YYYY-MM-DD de forma estable.
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}
