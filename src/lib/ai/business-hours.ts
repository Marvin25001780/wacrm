// ============================================================
// Horario de atención de la IA.
//
// La cuenta puede limitar las respuestas automáticas a una franja
// horaria por día de la semana, evaluada en su zona horaria. Fuera de
// la franja la IA guarda silencio (motivo `outside_hours`) y los
// mensajes quedan en la bandeja para un asesor; no se pierde nada ni
// se envía un aviso al cliente.
//
// Convenciones:
//   - La clave de día es `sun..sat` (coincide con getDay()).
//   - `start` y `end` son "HH:MM" en 24 horas.
//   - `start === end` = cerrado (no se puede distinguir de una franja
//     de 24 h; para eso se deja el día abierto de 00:00 a 23:59).
//   - `start > end` = la franja cruza la medianoche (p. ej. 22:00 a
//     06:00) y su madrugada cuenta como abierta también al día
//     siguiente.
// ============================================================

export type WeekdayKey = 'sun' | 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat'

export interface BusinessHoursDay {
  enabled: boolean
  /** Hora de apertura "HH:MM" (24 h). */
  start: string
  /** Hora de cierre "HH:MM" (24 h). */
  end: string
}

export type BusinessHours = Record<WeekdayKey, BusinessHoursDay>

export const WEEKDAY_KEYS: readonly WeekdayKey[] = [
  'sun',
  'mon',
  'tue',
  'wed',
  'thu',
  'fri',
  'sat',
]

export const DEFAULT_TIMEZONE = 'America/Caracas'

/**
 * Valores de partida cuando el día no viene en la configuración. El
 * horario nace apagado; si se enciende sin tocarlo, el negocio queda
 * abierto de lunes a sábado de 8:00 a 18:00 y cerrado el domingo.
 */
export const DEFAULT_BUSINESS_HOURS: BusinessHours = {
  sun: { enabled: false, start: '08:00', end: '18:00' },
  mon: { enabled: true, start: '08:00', end: '18:00' },
  tue: { enabled: true, start: '08:00', end: '18:00' },
  wed: { enabled: true, start: '08:00', end: '18:00' },
  thu: { enabled: true, start: '08:00', end: '18:00' },
  fri: { enabled: true, start: '08:00', end: '18:00' },
  sat: { enabled: true, start: '08:00', end: '18:00' },
}

/** "HH:MM" (o "H:MM") a minutos desde medianoche; null si es inválido. */
export function parseTimeToMinutes(value: unknown): number | null {
  if (typeof value !== 'string') return null
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim())
  if (!match) return null
  const hours = Number(match[1])
  const minutes = Number(match[2])
  if (!Number.isInteger(hours) || !Number.isInteger(minutes)) return null
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null
  return hours * 60 + minutes
}

/** Minutos desde medianoche a "HH:MM". */
export function formatMinutesToTime(total: number): string {
  const safe = ((Math.floor(total) % 1440) + 1440) % 1440
  const hours = Math.floor(safe / 60)
  const minutes = safe % 60
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`
}

/** Asegura un objeto con los 7 días y horas válidas. Tolerante a basura. */
export function normalizeBusinessHours(value: unknown): BusinessHours {
  const source =
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {}

  const result = {} as BusinessHours
  for (const key of WEEKDAY_KEYS) {
    const fallback = DEFAULT_BUSINESS_HOURS[key]
    const raw = source[key]
    const day =
      raw && typeof raw === 'object' && !Array.isArray(raw)
        ? (raw as Record<string, unknown>)
        : null
    const start = parseTimeToMinutes(day?.start)
    const end = parseTimeToMinutes(day?.end)
    result[key] = {
      enabled:
        typeof day?.enabled === 'boolean' ? day.enabled : fallback.enabled,
      start: start != null ? formatMinutesToTime(start) : fallback.start,
      end: end != null ? formatMinutesToTime(end) : fallback.end,
    }
  }
  return result
}

/** Devuelve una zona IANA válida; si no lo es, cae a America/Caracas. */
export function normalizeTimezone(value: unknown): string {
  const timezone = typeof value === 'string' ? value.trim() : ''
  if (!timezone) return DEFAULT_TIMEZONE
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(new Date())
    return timezone
  } catch {
    return DEFAULT_TIMEZONE
  }
}

const WEEKDAY_FROM_INTL: Record<string, WeekdayKey> = {
  Sun: 'sun',
  Mon: 'mon',
  Tue: 'tue',
  Wed: 'wed',
  Thu: 'thu',
  Fri: 'fri',
  Sat: 'sat',
}

interface LocalClock {
  weekday: WeekdayKey
  minutes: number
}

/**
 * Día de la semana y minuto del día en la zona horaria indicada. Usa
 * Intl (no la zona del servidor) porque el servidor de Vercel corre en
 * UTC y el negocio está en Venezuela.
 */
export function localClock(now: Date, timezone: string): LocalClock {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: normalizeTimezone(timezone),
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now)

  const pick = (type: string) =>
    parts.find((part) => part.type === type)?.value ?? ''

  const weekdayRaw = pick('weekday').replace(/[^A-Za-z]/g, '').slice(0, 3)
  const weekday = WEEKDAY_FROM_INTL[weekdayRaw] ?? 'sun'
  let hours = Number(pick('hour'))
  if (!Number.isFinite(hours) || hours === 24) hours = 0
  const minutesRaw = Number(pick('minute'))
  const minutes = Number.isFinite(minutesRaw) ? minutesRaw : 0
  return { weekday, minutes: hours * 60 + minutes }
}

function previousWeekday(key: WeekdayKey): WeekdayKey {
  const index = WEEKDAY_KEYS.indexOf(key)
  return WEEKDAY_KEYS[(index + 6) % 7]
}

function dayIsOpenAt(day: BusinessHoursDay, minutes: number): boolean {
  if (!day.enabled) return false
  const start = parseTimeToMinutes(day.start)
  const end = parseTimeToMinutes(day.end)
  if (start == null || end == null || start === end) return false
  if (start < end) return minutes >= start && minutes < end
  // Cruza medianoche: abierto desde `start` hasta las 23:59 y desde
  // las 00:00 hasta `end` (sin incluir el minuto de cierre).
  return minutes >= start || minutes < end
}

export interface BusinessHoursInput {
  timezone?: string | null
  hours?: unknown
}

/**
 * true si `now` cae dentro de la franja configurada. Si la franja cruza
 * la medianoche, la madrugada del día siguiente sigue contando como
 * abierta (se revisa la ventana del día anterior).
 */
export function isWithinBusinessHours(
  now: Date,
  input: BusinessHoursInput,
): boolean {
  if (Number.isNaN(now.getTime())) return false
  const hours = normalizeBusinessHours(input.hours)
  const timezone = normalizeTimezone(input.timezone)
  const { weekday, minutes } = localClock(now, timezone)

  if (dayIsOpenAt(hours[weekday], minutes)) return true

  const previous = hours[previousWeekday(weekday)]
  const prevStart = parseTimeToMinutes(previous.start)
  const prevEnd = parseTimeToMinutes(previous.end)
  if (
    previous.enabled &&
    prevStart != null &&
    prevEnd != null &&
    prevStart > prevEnd &&
    minutes < prevEnd
  ) {
    return true
  }
  return false
}
