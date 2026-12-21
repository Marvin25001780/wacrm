import { describe, it, expect } from 'vitest'
import {
  DEFAULT_BUSINESS_HOURS,
  DEFAULT_TIMEZONE,
  formatMinutesToTime,
  isWithinBusinessHours,
  localClock,
  normalizeBusinessHours,
  normalizeTimezone,
  parseTimeToMinutes,
  type BusinessHours,
} from './business-hours'

// Horas en America/Caracas (UTC-4 todo el año) para fechas fijas:
//   2026-06-15T14:00Z = lunes 10:00
//   2026-06-15T22:00Z = lunes 18:00
//   2026-06-14T14:00Z = domingo 10:00
//   2026-06-16T03:30Z = lunes 23:30
//   2026-06-16T09:00Z = martes 05:00
//   2026-06-16T10:00Z = martes 06:00
const MON_10 = new Date('2026-06-15T14:00:00Z')
const MON_18 = new Date('2026-06-15T22:00:00Z')
const SUN_10 = new Date('2026-06-14T14:00:00Z')
const MON_2330 = new Date('2026-06-16T03:30:00Z')
const TUE_05 = new Date('2026-06-16T09:00:00Z')
const TUE_06 = new Date('2026-06-16T10:00:00Z')

function hoursWith(
  days: Partial<Record<keyof BusinessHours, { enabled: boolean; start: string; end: string }>>,
): BusinessHours {
  const base = normalizeBusinessHours(null)
  // Todos los dias cerrados para que solo cuente lo que pase el test.
  for (const key of Object.keys(base) as Array<keyof BusinessHours>) {
    base[key] = { enabled: false, start: '08:00', end: '18:00' }
  }
  for (const [key, value] of Object.entries(days)) {
    base[key as keyof BusinessHours] = value!
  }
  return base
}

describe('parseTimeToMinutes / formatMinutesToTime', () => {
  it('parsea HH:MM de 24 horas', () => {
    expect(parseTimeToMinutes('00:00')).toBe(0)
    expect(parseTimeToMinutes('8:05')).toBe(485)
    expect(parseTimeToMinutes('18:30')).toBe(1110)
    expect(parseTimeToMinutes('23:59')).toBe(1439)
  })

  it('rechaza horas invalidas o basura', () => {
    expect(parseTimeToMinutes('24:00')).toBeNull()
    expect(parseTimeToMinutes('12:60')).toBeNull()
    expect(parseTimeToMinutes('abc')).toBeNull()
    expect(parseTimeToMinutes('12')).toBeNull()
    expect(parseTimeToMinutes(null)).toBeNull()
    expect(parseTimeToMinutes(720)).toBeNull()
  })

  it('formatea minutos de vuelta a HH:MM', () => {
    expect(formatMinutesToTime(0)).toBe('00:00')
    expect(formatMinutesToTime(485)).toBe('08:05')
    expect(formatMinutesToTime(1439)).toBe('23:59')
  })
})

describe('normalizeTimezone', () => {
  it('acepta una zona IANA valida', () => {
    expect(normalizeTimezone('America/Bogota')).toBe('America/Bogota')
    expect(normalizeTimezone('  UTC  ')).toBe('UTC')
  })

  it('cae a America/Caracas si falta o es invalida', () => {
    expect(normalizeTimezone(null)).toBe(DEFAULT_TIMEZONE)
    expect(normalizeTimezone('')).toBe(DEFAULT_TIMEZONE)
    expect(normalizeTimezone('No/Existe')).toBe(DEFAULT_TIMEZONE)
    expect(normalizeTimezone(123)).toBe(DEFAULT_TIMEZONE)
  })
})

describe('normalizeBusinessHours', () => {
  it('completa los 7 dias cuando no llega nada', () => {
    expect(normalizeBusinessHours(null)).toEqual(DEFAULT_BUSINESS_HOURS)
    expect(normalizeBusinessHours({})).toEqual(DEFAULT_BUSINESS_HOURS)
  })

  it('conserva los dias validos y sanea horas invalidas', () => {
    const result = normalizeBusinessHours({
      mon: { enabled: false, start: '10:00', end: '14:30' },
      tue: { enabled: true, start: '99:00', end: 'bar' },
      wed: { enabled: 'yes', start: '7:00', end: '9:00' },
    })

    expect(result.mon).toEqual({ enabled: false, start: '10:00', end: '14:30' })
    // Horas invalidas vuelven al default del dia.
    expect(result.tue).toEqual({
      enabled: true,
      start: DEFAULT_BUSINESS_HOURS.tue.start,
      end: DEFAULT_BUSINESS_HOURS.tue.end,
    })
    // enabled no booleano vuelve al default; horas validas se normalizan.
    expect(result.wed).toEqual({
      enabled: DEFAULT_BUSINESS_HOURS.wed.enabled,
      start: '07:00',
      end: '09:00',
    })
  })

  it('ignora basura que no sea objeto', () => {
    expect(normalizeBusinessHours('nope')).toEqual(DEFAULT_BUSINESS_HOURS)
    expect(normalizeBusinessHours([1, 2, 3])).toEqual(DEFAULT_BUSINESS_HOURS)
  })
})

describe('localClock', () => {
  it('calcula dia y minuto en la zona horaria, no en UTC', () => {
    expect(localClock(MON_10, 'America/Caracas')).toEqual({
      weekday: 'mon',
      minutes: 600,
    })
    // El mismo instante en UTC ya es lunes 14:00.
    expect(localClock(MON_10, 'UTC')).toEqual({
      weekday: 'mon',
      minutes: 840,
    })
  })
})

describe('isWithinBusinessHours', () => {
  it('abre dentro de la franja y cierra en el minuto de cierre', () => {
    const hours = hoursWith({ mon: { enabled: true, start: '08:00', end: '18:00' } })
    expect(
      isWithinBusinessHours(MON_10, { timezone: 'America/Caracas', hours }),
    ).toBe(true)
    // 18:00 en punto es el cierre: ya no atiende.
    expect(
      isWithinBusinessHours(MON_18, { timezone: 'America/Caracas', hours }),
    ).toBe(false)
  })

  it('un dia desactivado queda cerrado todo el dia', () => {
    const hours = hoursWith({ mon: { enabled: false, start: '08:00', end: '18:00' } })
    expect(
      isWithinBusinessHours(MON_10, { timezone: 'America/Caracas', hours }),
    ).toBe(false)
  })

  it('con el horario por defecto el domingo esta cerrado y el lunes abierto', () => {
    expect(
      isWithinBusinessHours(SUN_10, {
        timezone: 'America/Caracas',
        hours: DEFAULT_BUSINESS_HOURS,
      }),
    ).toBe(false)
    expect(
      isWithinBusinessHours(MON_10, {
        timezone: 'America/Caracas',
        hours: DEFAULT_BUSINESS_HOURS,
      }),
    ).toBe(true)
  })

  it('evalua en la zona horaria configurada', () => {
    const hours = hoursWith({ mon: { enabled: true, start: '19:00', end: '20:00' } })
    // 2026-06-15T22:30Z: en Caracas es lunes 18:30 (cerrado); en UTC, 22:30 (cerrado).
    // Usamos 2026-06-15T23:30Z: Caracas lunes 19:30 (abierto); UTC lunes 23:30 (cerrado).
    const instant = new Date('2026-06-15T23:30:00Z')
    expect(
      isWithinBusinessHours(instant, { timezone: 'America/Caracas', hours }),
    ).toBe(true)
    expect(isWithinBusinessHours(instant, { timezone: 'UTC', hours })).toBe(
      false,
    )
  })

  it('soporta franjas que cruzan la medianoche y su madrugada siguiente', () => {
    // Lunes 22:00 -> 06:00 del martes.
    const hours = hoursWith({ mon: { enabled: true, start: '22:00', end: '06:00' } })

    // Lunes 23:30 (Caracas) entra en la franja del lunes.
    expect(
      isWithinBusinessHours(MON_2330, { timezone: 'America/Caracas', hours }),
    ).toBe(true)
    // Martes 05:00 sigue siendo la madrugada de la franja del lunes.
    expect(
      isWithinBusinessHours(TUE_05, { timezone: 'America/Caracas', hours }),
    ).toBe(true)
    // A las 06:00 en punto ya cerro.
    expect(
      isWithinBusinessHours(TUE_06, { timezone: 'America/Caracas', hours }),
    ).toBe(false)
  })

  it('start igual a end se trata como cerrado', () => {
    const hours = hoursWith({ mon: { enabled: true, start: '10:00', end: '10:00' } })
    expect(
      isWithinBusinessHours(MON_10, { timezone: 'America/Caracas', hours }),
    ).toBe(false)
  })

  it('una fecha invalida nunca esta dentro del horario', () => {
    expect(
      isWithinBusinessHours(new Date('invalid'), {
        timezone: 'America/Caracas',
        hours: DEFAULT_BUSINESS_HOURS,
      }),
    ).toBe(false)
  })
})
