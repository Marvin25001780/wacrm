import { describe, expect, it } from 'vitest'

import {
  aiReplyDebounceMs,
  buildSystemPrompt,
  channelFormatInstruction,
} from './defaults'

describe('formato de respuesta por canal', () => {
  it('SMS pide un solo mensaje corto sin bloque de opciones', () => {
    const hint = channelFormatInstruction('sms')
    expect(hint).toContain('UN solo mensaje corto')
    expect(hint).toContain('Opciones:')
  })

  it('WhatsApp pide un solo mensaje breve sin listas ni opciones', () => {
    const hint = channelFormatInstruction('whatsapp')
    expect(hint).toContain('UN solo mensaje breve')
    expect(hint).toContain('Opciones:')
  })

  it('canales desconocidos o vacios no agregan instruccion', () => {
    expect(channelFormatInstruction(null)).toBeNull()
    expect(channelFormatInstruction('email')).toBeNull()
  })

  it('buildSystemPrompt inserta la guia del canal y mantiene el protocolo de handoff', () => {
    const prompt = buildSystemPrompt({
      userPrompt: 'Atiende una tienda',
      mode: 'auto_reply',
      channel: 'sms',
    })
    expect(prompt).toContain('Canal SMS:')
    expect(prompt).toContain('Atiende una tienda')
    expect(prompt).toContain('HANDOFF')
  })
})

describe('aiReplyDebounceMs', () => {
  it('en tests no espera aunque la configuracion pida un retraso', () => {
    const prev = process.env.AI_REPLY_DEBOUNCE_MS
    process.env.AI_REPLY_DEBOUNCE_MS = '2500'
    try {
      expect(aiReplyDebounceMs()).toBe(0)
    } finally {
      if (prev === undefined) delete process.env.AI_REPLY_DEBOUNCE_MS
      else process.env.AI_REPLY_DEBOUNCE_MS = prev
    }
  })
})
