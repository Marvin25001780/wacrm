// ============================================================
// CSV y plantillas del envío masivo de SMS.
//
// El parser anterior hacía `text.split(",")` y `text.split("\n")`: se
// rompía con comillas, con BOM de Excel, con CRLF y con nombres que
// contenían comas. Aquí va un parser CSV mínimo pero correcto y el
// plan de envío (normaliza el teléfono, deduplica y sustituye
// `{{ columna }}`), separado del componente para poder probarlo.
// ============================================================

import { toSmsE164 } from './phone'

export interface ParsedCsv {
  headers: string[]
  rows: Record<string, string>[]
}

export interface BulkSmsItem {
  to: string
  message: string
  raw: string
}

export interface BulkSmsSkip {
  raw: string
  reason: string
}

export interface BulkSmsPlan {
  items: BulkSmsItem[]
  invalid: BulkSmsSkip[]
  duplicates: BulkSmsSkip[]
}

/** Parser CSV con campos entre comillas ("" escapa una comilla). */
export function parseCsv(input: string): ParsedCsv {
  const text = (input ?? '').replace(/^\uFEFF/, '')
  const table: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i++
        } else {
          inQuotes = false
        }
      } else {
        field += ch
      }
      continue
    }

    if (ch === '"') {
      inQuotes = true
      continue
    }
    if (ch === ',') {
      row.push(field)
      field = ''
      continue
    }
    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      row.push(field)
      field = ''
      if (row.some((value) => value.trim() !== '')) table.push(row)
      row = []
      continue
    }
    field += ch
  }

  row.push(field)
  if (row.some((value) => value.trim() !== '')) table.push(row)

  if (table.length === 0) return { headers: [], rows: [] }

  const headers = table[0].map((header) => header.trim())
  const validHeaders = headers.filter(Boolean)
  const rows = table.slice(1).map((cells) => {
    const out: Record<string, string> = {}
    headers.forEach((header, index) => {
      if (!header) return
      out[header] = (cells[index] ?? '').trim()
    })
    return out
  })

  return { headers: validHeaders, rows }
}

/** Sustituye `{{ columna }}` / `{{columna}}` por el valor de la fila. */
export function renderSmsTemplate(
  template: string,
  row: Record<string, string>,
): string {
  return (template ?? '').replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (_match, key: string) => {
    return row[key.trim()] ?? ''
  })
}

/**
 * Arma el plan de envío masivo:
 *   - normaliza el teléfono a E.164 (acepta 0414…, 414…, +58…);
 *   - descarta teléfonos inválidos y destinatarios repetidos;
 *   - renderiza la plantilla por fila.
 * Nada de esto sale al gateway: el componente decide el ritmo.
 */
export function planBulkSms(
  rows: Record<string, string>[],
  phoneColumn: string,
  template: string,
): BulkSmsPlan {
  const items: BulkSmsItem[] = []
  const invalid: BulkSmsSkip[] = []
  const duplicates: BulkSmsSkip[] = []
  const seen = new Set<string>()

  if (!phoneColumn) {
    return {
      items,
      invalid: rows.map(() => ({ raw: '', reason: 'sin columna de teléfono' })),
      duplicates,
    }
  }

  for (const row of rows) {
    const raw = (row[phoneColumn] ?? '').trim()
    if (!raw) {
      invalid.push({ raw, reason: 'sin teléfono' })
      continue
    }

    const to = toSmsE164(raw)
    if (!to) {
      invalid.push({ raw, reason: 'teléfono inválido' })
      continue
    }

    if (seen.has(to)) {
      duplicates.push({ raw, reason: 'repetido' })
      continue
    }

    const message = renderSmsTemplate(template, row).trim()
    if (!message) {
      invalid.push({ raw, reason: 'mensaje vacío' })
      continue
    }

    seen.add(to)
    items.push({ to, message, raw })
  }

  return { items, invalid, duplicates }
}
