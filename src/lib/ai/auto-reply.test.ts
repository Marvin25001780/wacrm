import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { AiConfig } from './types'
import { DEFAULT_BUSINESS_HOURS } from './business-hours'

// Shared, hoisted mock state so the module mocks can close over it.
const h = vi.hoisted(() => ({
  loadAiConfig: vi.fn(),
  buildConversationContext: vi.fn(),
  generateReply: vi.fn(),
  sendMessageToConversation: vi.fn(),
  ensureAudioTranscript: vi.fn(),
  loadTranscriptionConfig: vi.fn(),
  lastMessageIsUntranscribedAudio: vi.fn(),
  notifyAiHandoff: vi.fn(),
  recordAiHandoffNote: vi.fn(),
  recordUnansweredQuestion: vi.fn(),
  resolveAssignmentAgent: vi.fn(),
  state: {
    conv: null as Record<string, unknown> | null,
    autoResponders: [] as { id: string }[],
    /** Ultimo mensaje del hilo (para la guarda anti-duplicados). */
    latestMessage: { sender_type: 'customer' } as {
      sender_type?: string | null
    } | null,
    /** Agente activo de la cuenta (null = el motor cae al prompt global). */
    activeAgent: null as Record<string, unknown> | null,
    claim: true as boolean,
    updatePayload: null as Record<string, unknown> | null,
    updates: [] as Record<string, unknown>[],
    rpcCalls: [] as { name: string; args: unknown }[],
    /** Simula una base sin migración 072 (columna del lock ausente). */
    missingLockColumn: false,
    /** Filtro usado al reclamar el lock (`eq` con null nunca debía usarse). */
    lockFilter: null as { op: 'eq' | 'is'; value: unknown } | null,
  },
}))

/**
 * Build a generic PostgREST-style chain for mocks.
 * Every builder method returns itself; the chain is thenable via the
 * underlying `Promise` so callers can `await` the terminal method or
 * the chain directly.
 */
function pgChain(result: unknown = null, error: unknown = null) {
  const p = Promise.resolve({ data: result, error })
  const chain = {
    select: () => chain,
    eq: () => chain,
    is: () => chain,
    in: () => chain,
    limit: () => p,               // SELECT-like terminal
    order: () => chain,
    maybeSingle: () => p,          // SELECT-like terminal
    then: p.then.bind(p),          // make the chain itself thenable
    catch: p.catch.bind(p),
  }
  return chain
}

/**
 * Emula el UPDATE condicional del lock como PostgREST: `eq.null` no
 * coincide con ninguna fila; para reclamar un lock NULL hace falta `is.null`.
 */
function lockClaimChain() {
  let matched = true
  const chain = {
    eq: (column: string, value: unknown) => {
      if (column === 'ai_processing_at') {
        h.state.lockFilter = { op: 'eq', value }
        matched =
          value !== null &&
          value !== undefined &&
          value === (h.state.conv?.ai_processing_at ?? null)
      }
      return chain
    },
    is: (column: string, value: unknown) => {
      if (column === 'ai_processing_at') {
        h.state.lockFilter = { op: 'is', value }
        matched = (h.state.conv?.ai_processing_at ?? null) === value
      }
      return chain
    },
    select: () => chain,
    maybeSingle: () =>
      Promise.resolve({
        data: matched ? { id: 'conv-1' } : null,
        error: null,
      }),
  }
  return chain
}

vi.mock('./config', () => ({ loadAiConfig: h.loadAiConfig }))
vi.mock('./context', () => ({ buildConversationContext: h.buildConversationContext }))
vi.mock('./generate', () => ({ generateReply: h.generateReply }))
vi.mock('./transcribe', () => ({
  ensureAudioTranscript: h.ensureAudioTranscript,
  loadTranscriptionConfig: h.loadTranscriptionConfig,
  lastMessageIsUntranscribedAudio: h.lastMessageIsUntranscribedAudio,
}))
function latestMessageChain(result: unknown) {
  const p = Promise.resolve({ data: result, error: null })
  const chain = {
    select: () => chain,
    eq: () => chain,
    order: () => chain,
    limit: () => chain,
    maybeSingle: () => p,
    then: p.then.bind(p),
    catch: p.catch.bind(p),
  }
  return chain
}

vi.mock('./handoff', () => ({
  notifyAiHandoff: h.notifyAiHandoff,
  recordAiHandoffNote: h.recordAiHandoffNote,
}))
vi.mock('./unanswered', () => ({
  recordUnansweredQuestion: h.recordUnansweredQuestion,
}))
vi.mock('@/lib/assignments/resolve', () => ({
  resolveAssignmentAgent: h.resolveAssignmentAgent,
}))
vi.mock('@/lib/whatsapp/send-message', () => ({
  sendMessageToConversation: h.sendMessageToConversation,
}))
vi.mock('./admin-client', () => ({
  supabaseAdmin: () => ({
    from: (table: string) => {
      if (table === 'automations') {
        return pgChain(h.state.autoResponders)
      }
      // Agentes de IA: el activo llega como lista (LIMIT 1).
      if (table === 'ai_agents') {
        return pgChain(h.state.activeAgent ? [h.state.activeAgent] : [])
      }
      if (table === 'messages') {
        return latestMessageChain(h.state.latestMessage)
      }
      // conversations
      return {
        select: (cols?: string) => {
          if (
            h.state.missingLockColumn &&
            typeof cols === 'string' &&
            cols.includes('ai_processing_at')
          ) {
            return pgChain(null, {
              code: '42703',
              message: 'column conversations.ai_processing_at does not exist',
            })
          }
          return pgChain(h.state.conv)
        },
        update: (payload: Record<string, unknown>) => {
          h.state.updatePayload = payload
          h.state.updates.push(payload)
          const isLockClaim =
            'ai_processing_at' in payload && payload.ai_processing_at !== null
          return isLockClaim
            ? lockClaimChain()
            : pgChain({ id: 'locked' })
        },
      }
    },
    rpc: (name: string, args: unknown) => {
      h.state.rpcCalls.push({ name, args })
      return Promise.resolve({ data: h.state.claim, error: null })
    },
  }),
}))

import { dispatchInboundToAiReply } from './auto-reply'

const ARGS = {
  accountId: 'acct-1',
  conversationId: 'conv-1',
  contactId: 'contact-1',
  configOwnerUserId: 'user-1',
}

function aiConfig(overrides: Partial<AiConfig> = {}): AiConfig {
  return {
    provider: 'openai',
    model: 'gpt-test',
    apiKey: 'sk-test',
    systemPrompt: null,
    isActive: true,
    autoReplyEnabled: true,
    autoReplyMaxPerConversation: 3,
    ...overrides,
  }
}

beforeEach(() => {
  h.state.conv = {
    assigned_agent_id: null,
    ai_autoreply_disabled: false,
    ai_reply_count: 0,
    channel: 'whatsapp',
  }
  h.state.autoResponders = []
  h.state.latestMessage = { sender_type: 'customer' }
  h.state.activeAgent = null
  h.state.claim = true
  h.state.updatePayload = null
  h.state.updates = []
  h.state.rpcCalls = []
  h.state.missingLockColumn = false
  h.state.lockFilter = null
  h.loadAiConfig.mockResolvedValue(aiConfig())
  h.loadTranscriptionConfig.mockResolvedValue({
    provider: 'openai',
    model: 'gpt-test',
    apiKey: 'sk-test',
  })
  h.ensureAudioTranscript.mockResolvedValue(null)
  h.lastMessageIsUntranscribedAudio.mockResolvedValue(false)
  h.notifyAiHandoff.mockReset()
  h.notifyAiHandoff.mockResolvedValue(1)
  h.recordAiHandoffNote.mockReset()
  h.recordAiHandoffNote.mockResolvedValue(true)
  h.recordUnansweredQuestion.mockReset()
  h.recordUnansweredQuestion.mockResolvedValue(true)
  h.resolveAssignmentAgent.mockReset()
  h.resolveAssignmentAgent.mockResolvedValue(null)
  h.buildConversationContext.mockResolvedValue([{ role: 'user', content: 'hi' }])
  h.generateReply.mockResolvedValue({ text: 'Hello!', handoff: false })
  h.sendMessageToConversation.mockResolvedValue({
    messageId: 'm1',
    whatsappMessageId: 'wamid-1',
  })
})

describe('dispatchInboundToAiReply — agente activo (A5)', () => {
  it('builds the prompt from the active agent, not the global one', async () => {
    h.state.activeAgent = {
      id: 'agent-1',
      channels: ['whatsapp'],
      objective: 'Reservar cita para el taller',
      behavior: 'Saluda y agenda',
      tone: ['cercano'],
      prohibited_rules: ['no promete precios'],
    }
    await dispatchInboundToAiReply(ARGS)
    const sys = h.generateReply.mock.calls[0][0].systemPrompt as string
    expect(sys).toContain('Objetivo:\nReservar cita para el taller')
    expect(sys).toContain('Tono: cercano')
    // No se filtran los metadatos del mock de conversación como agente.
    expect(sys).not.toContain('assigned_agent_id')
  })

  it('devuelve el turno del agente cuando el envío falla', async () => {
    h.state.activeAgent = {
      id: 'agent-1',
      channels: ['whatsapp'],
      objective: 'Reservar cita para el taller',
      behavior: 'Saluda y agenda',
      tone: ['cercano'],
      prohibited_rules: [],
    }
    h.state.conv = {
      assigned_agent_id: null,
      ai_reply_count: 1,
      channel: 'whatsapp',
    }
    h.sendMessageToConversation.mockRejectedValueOnce(new Error('sin conexión'))

    const outcome = await dispatchInboundToAiReply(ARGS)

    expect(outcome.reason).toBe('error')
    expect(h.state.updates.some((u) => u.ai_reply_count === 0)).toBe(true)
  })
})

describe('dispatchInboundToAiReply — sin agente activo (fallback)', () => {
  it('keeps the account-global prompt behavior', async () => {
    await dispatchInboundToAiReply(ARGS)
    expect(h.sendMessageToConversation).toHaveBeenCalled()
    // El agente no se consultó (no hay filas) — el prompt no menciona
    // el encabezado de personalidad.
    const sys = h.generateReply.mock.calls[0][0].systemPrompt as string
    expect(sys).not.toContain('Objetivo:\nReservar')
  })
})

describe('dispatchInboundToAiReply — eligibility gates', () => {
  it('claims a slot and sends on the happy path', async () => {
    await dispatchInboundToAiReply(ARGS)
    expect(h.state.rpcCalls).toEqual([
      {
        name: 'claim_ai_reply_slot',
        args: { conversation_id: 'conv-1', max_replies: 3 },
      },
    ])
    expect(h.sendMessageToConversation).toHaveBeenCalledWith(
      expect.anything(),
      'acct-1',
      expect.objectContaining({
        conversationId: 'conv-1',
        contentText: 'Hello!',
        senderType: 'bot',
      }),
    )
    // Un envío correcto no toca el contador del hilo.
    expect(h.state.updates.some((u) => 'ai_reply_count' in u)).toBe(false)
  })

  it('reclama el lock con IS NULL cuando el hilo aún no tiene lock', async () => {
    // Regresión: `.eq('ai_processing_at', null)` genera `eq.null`, que
    // PostgREST no hace coincidir con ninguna fila y bloqueaba todo reply.
    const outcome = await dispatchInboundToAiReply(ARGS)

    expect(outcome.replied).toBe(true)
    expect(h.state.lockFilter).toEqual({ op: 'is', value: null })
    expect(h.sendMessageToConversation).toHaveBeenCalled()
  })

  it('usa EQ con el timestamp cuando el lock anterior ya venció', async () => {
    const stale = '2020-01-01T00:00:00.000Z'
    h.state.conv = {
      assigned_agent_id: null,
      ai_reply_count: 0,
      channel: 'whatsapp',
      ai_processing_at: stale,
    }

    const outcome = await dispatchInboundToAiReply(ARGS)

    expect(outcome.replied).toBe(true)
    expect(h.state.lockFilter).toEqual({ op: 'eq', value: stale })
  })

  it('devuelve el turno cuando el envío falla', async () => {
    h.state.conv = {
      assigned_agent_id: null,
      ai_reply_count: 2,
      channel: 'whatsapp',
    }
    h.sendMessageToConversation.mockRejectedValueOnce(new Error('token vencido'))

    const outcome = await dispatchInboundToAiReply(ARGS)

    expect(outcome.replied).toBe(false)
    expect(outcome.reason).toBe('error')
    // El turno se devuelve: el cliente nunca recibió el mensaje.
    expect(h.state.updates.some((u) => u.ai_reply_count === 1)).toBe(true)
  })

  it('stands down when an active message-level automation exists', async () => {
    h.state.autoResponders = [{ id: 'auto-1' }]
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.sendMessageToConversation).not.toHaveBeenCalled()
  })

  it('does not send when the atomic slot claim loses the race', async () => {
    h.state.claim = false
    await dispatchInboundToAiReply(ARGS)
    // It still attempts the claim, but the send is skipped.
    expect(h.state.rpcCalls).toHaveLength(1)
    expect(h.sendMessageToConversation).not.toHaveBeenCalled()
  })

  it('skips when AI is off / not configured', async () => {
    h.loadAiConfig.mockResolvedValue(null)
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.sendMessageToConversation).not.toHaveBeenCalled()
  })

  it('transcribe aunque la IA esté apagada (solo necesita la clave)', async () => {
    h.loadAiConfig.mockResolvedValue(null)

    const outcome = await dispatchInboundToAiReply(ARGS)

    expect(outcome.reason).toBe('no_config')
    expect(h.ensureAudioTranscript).toHaveBeenCalledTimes(1)
    expect(h.generateReply).not.toHaveBeenCalled()
  })

  it('skips when auto-reply is disabled for the account', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ autoReplyEnabled: false }))
    await dispatchInboundToAiReply(ARGS)
    expect(h.sendMessageToConversation).not.toHaveBeenCalled()
  })

  it('transcribe el audio antes de decidir si responde', async () => {
    // Las respuestas automáticas están apagadas, pero el asesor igual
    // necesita leer la nota de voz en la bandeja: la transcripción no
    // depende de esa guarda.
    h.loadAiConfig.mockResolvedValue(aiConfig({ autoReplyEnabled: false }))

    const outcome = await dispatchInboundToAiReply(ARGS)

    expect(outcome.reason).toBe('auto_reply_disabled')
    expect(h.ensureAudioTranscript).toHaveBeenCalledWith(
      expect.anything(),
      'acct-1',
      'conv-1',
      expect.objectContaining({ provider: 'openai' }),
    )
  })

  it('no contesta a ciegas cuando la nota de voz quedó sin transcribir', async () => {
    // El audio era el último mensaje y no se pudo transcribir: el
    // contexto no lo incluye, así que responder sería contestarle al
    // mensaje anterior.
    h.lastMessageIsUntranscribedAudio.mockResolvedValue(true)

    const outcome = await dispatchInboundToAiReply(ARGS)

    expect(outcome.reason).toBe('audio_not_transcribed')
    expect(h.sendMessageToConversation).not.toHaveBeenCalled()
  })

  it('skips when a human agent is assigned', async () => {
    h.state.conv = {
      assigned_agent_id: 'agent-9',
      ai_autoreply_disabled: false,
      ai_reply_count: 0,
      channel: 'whatsapp',
    }
    await dispatchInboundToAiReply(ARGS)
    expect(h.sendMessageToConversation).not.toHaveBeenCalled()
  })

  it('respeta la pausa de la IA en el hilo (derivado o asesor respondio)', async () => {
    h.state.conv = {
      assigned_agent_id: null,
      ai_autoreply_disabled: true,
      ai_reply_count: 0,
      channel: 'whatsapp',
    }
    const outcome = await dispatchInboundToAiReply(ARGS)
    expect(outcome.reason).toBe('ai_paused')
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.sendMessageToConversation).not.toHaveBeenCalled()
  })

  it('no duplica respuesta si el ultimo mensaje ya no es del cliente', async () => {
    h.state.latestMessage = { sender_type: 'bot' }
    const outcome = await dispatchInboundToAiReply(ARGS)
    expect(outcome.reason).toBe('already_answered')
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.sendMessageToConversation).not.toHaveBeenCalled()
  })

  it('skips when the per-conversation cap is reached', async () => {
    h.state.conv = {
      assigned_agent_id: null,
      ai_autoreply_disabled: false,
      ai_reply_count: 3,
      channel: 'whatsapp',
    }
    await dispatchInboundToAiReply(ARGS)
    expect(h.sendMessageToConversation).not.toHaveBeenCalled()
  })

  it('skips when there is nothing to reply to', async () => {
    h.buildConversationContext.mockResolvedValue([])
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.sendMessageToConversation).not.toHaveBeenCalled()
  })
})

describe('dispatchInboundToAiReply — base sin migración 072', () => {
  it('responde aunque falte conversations.ai_processing_at', async () => {
    h.state.missingLockColumn = true
    h.state.conv = {
      assigned_agent_id: null,
      ai_reply_count: 0,
      channel: 'whatsapp',
    }

    await dispatchInboundToAiReply(ARGS)

    expect(h.generateReply).toHaveBeenCalled()
    expect(h.sendMessageToConversation).toHaveBeenCalledWith(
      expect.anything(),
      'acct-1',
      expect.objectContaining({ conversationId: 'conv-1', senderType: 'bot' }),
    )
  })
})

describe('dispatchInboundToAiReply — canales del agente', () => {
  it('responde SMS cuando el agente eligió SMS', async () => {
    h.state.activeAgent = {
      id: 'agent-sms',
      channels: ['sms'],
      objective: 'Atender SMS',
      behavior: 'Responde breve',
      tone: [],
      prohibited_rules: [],
    }
    h.state.conv = {
      assigned_agent_id: null,
      ai_autoreply_disabled: false,
      ai_reply_count: 0,
      channel: 'sms',
    }

    await dispatchInboundToAiReply(ARGS)

    expect(h.generateReply).toHaveBeenCalled()
    const prompt = String(
      (h.generateReply.mock.calls.at(-1)?.[0] as { systemPrompt?: unknown })
        ?.systemPrompt ?? '',
    )
    expect(prompt).toContain('Canal SMS:')
    expect(h.sendMessageToConversation).toHaveBeenCalledWith(
      expect.anything(),
      'acct-1',
      expect.objectContaining({
        conversationId: 'conv-1',
        senderType: 'bot',
      }),
    )
  })

  it('no responde WhatsApp si el agente solo eligió SMS', async () => {
    h.state.activeAgent = {
      id: 'agent-sms',
      channels: ['sms'],
      objective: 'Atender SMS',
      behavior: null,
      tone: [],
      prohibited_rules: [],
    }

    await dispatchInboundToAiReply(ARGS)

    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.sendMessageToConversation).not.toHaveBeenCalled()
  })

  it('sin agente activo, el prompt global no responde SMS', async () => {
    h.state.conv = {
      assigned_agent_id: null,
      ai_autoreply_disabled: false,
      ai_reply_count: 0,
      channel: 'sms',
    }

    await dispatchInboundToAiReply(ARGS)

    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.sendMessageToConversation).not.toHaveBeenCalled()
  })

  it('sin agente activo, el prompt global no responde Instagram', async () => {
    h.state.conv = {
      assigned_agent_id: null,
      ai_autoreply_disabled: false,
      ai_reply_count: 0,
      channel: 'instagram',
    }

    await dispatchInboundToAiReply(ARGS)

    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.sendMessageToConversation).not.toHaveBeenCalled()
  })

  it('un agente antiguo sin channels conserva WhatsApp', async () => {
    h.state.activeAgent = {
      id: 'agent-legacy',
      objective: 'Atención',
      behavior: null,
      tone: [],
      prohibited_rules: [],
    }

    await dispatchInboundToAiReply(ARGS)

    expect(h.generateReply).toHaveBeenCalled()
    expect(h.sendMessageToConversation).toHaveBeenCalled()
  })
})

describe('dispatchInboundToAiReply — handoff', () => {
  it('disables auto-reply, escalates and notifies the team on handoff', async () => {
    h.state.conv = {
      assigned_agent_id: null,
      ai_reply_count: 0,
      channel: 'whatsapp',
      last_message_text: 'Quiero hablar con un asesor',
    }
    h.generateReply.mockResolvedValue({ text: '', handoff: true })
    await dispatchInboundToAiReply(ARGS)
    expect(h.sendMessageToConversation).not.toHaveBeenCalled()
    expect(h.state.updatePayload).toEqual({
      ai_autoreply_disabled: true,
      ai_processing_at: null,
      status: 'escalated',
    })
    expect(h.state.rpcCalls).toHaveLength(0)
    expect(h.notifyAiHandoff).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        accountId: 'acct-1',
        conversationId: 'conv-1',
        contactId: 'contact-1',
        agentName: null,
        channel: 'whatsapp',
        lastMessageText: 'Quiero hablar con un asesor',
      }),
    )
    expect(h.recordAiHandoffNote).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        accountId: 'acct-1',
        contactId: 'contact-1',
        userId: 'user-1',
        channel: 'whatsapp',
        messages: [{ role: 'user', content: 'hi' }],
      }),
    )
    // La pregunta que no se resolvio queda registrada para revisarla.
    expect(h.recordUnansweredQuestion).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        accountId: 'acct-1',
        conversationId: 'conv-1',
        contactId: 'contact-1',
        question: 'hi',
        channel: 'whatsapp',
      }),
    )
  })

  it('asigna automaticamente segun las reglas y no duplica el aviso al asignado', async () => {
    h.resolveAssignmentAgent.mockResolvedValue('user-2')
    h.generateReply.mockResolvedValue({ text: '', handoff: true })

    await dispatchInboundToAiReply(ARGS)

    expect(h.resolveAssignmentAgent).toHaveBeenCalledWith(expect.anything(), {
      accountId: 'acct-1',
      channel: 'whatsapp',
    })
    expect(h.state.updatePayload).toEqual({
      ai_autoreply_disabled: true,
      ai_processing_at: null,
      status: 'escalated',
      assigned_agent_id: 'user-2',
    })
    expect(h.notifyAiHandoff).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ excludeUserIds: ['user-2'] }),
    )
  })

  it('incluye el nombre del agente activo al notificar el handoff', async () => {
    h.state.activeAgent = {
      id: 'agent-sofia',
      name: 'Sofia',
      channels: ['whatsapp'],
      objective: 'Atender',
      behavior: null,
      tone: [],
      prohibited_rules: [],
    }
    h.generateReply.mockResolvedValue({ text: '', handoff: true })
    await dispatchInboundToAiReply(ARGS)
    expect(h.state.updatePayload).toEqual({
      ai_autoreply_disabled: true,
      ai_processing_at: null,
      status: 'escalated',
    })
    expect(h.notifyAiHandoff).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ agentName: 'Sofia' }),
    )
    expect(h.recordUnansweredQuestion).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ agentId: 'agent-sofia', agentName: 'Sofia' }),
    )
  })
})

describe('dispatchInboundToAiReply — ciclo limpio tras reabrir', () => {
  it('pide el contexto solo despues del ultimo cierre', async () => {
    const closedAt = '2026-12-01T10:00:00.000Z'
    h.state.conv = {
      assigned_agent_id: null,
      ai_autoreply_disabled: false,
      ai_reply_count: 0,
      channel: 'whatsapp',
      last_closed_at: closedAt,
    }

    await dispatchInboundToAiReply(ARGS)

    expect(h.buildConversationContext).toHaveBeenCalledWith(
      expect.anything(),
      'conv-1',
      undefined,
      { after: closedAt, includeImages: true },
    )
  })

  it('omite notificaciones desde una imagen cuando el proveedor no tiene vision', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ provider: 'deepseek' }))
    h.state.latestMessage = {
      sender_type: 'customer',
      content_type: 'image',
      content_text: null,
    } as never

    const outcome = await dispatchInboundToAiReply(ARGS)

    expect(outcome.reason).toBe('image_without_vision')
    expect(h.generateReply).not.toHaveBeenCalled()
  })

  it('adjunta imagenes al contexto cuando el proveedor tiene vision', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ provider: 'gemini' }))

    await dispatchInboundToAiReply(ARGS)

    expect(h.buildConversationContext).toHaveBeenCalledWith(
      expect.anything(),
      'conv-1',
      undefined,
      { includeImages: true },
    )
  })

  it('no filtra el contexto cuando el hilo nunca se reabrio', async () => {
    await dispatchInboundToAiReply(ARGS)
    expect(h.buildConversationContext).toHaveBeenCalledWith(
      expect.anything(),
      'conv-1',
      undefined,
      { includeImages: true },
    )
  })
})

describe('dispatchInboundToAiReply - horario de atencion (155)', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('no responde fuera del horario configurado', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    // Lunes 10:00 en America/Caracas.
    vi.setSystemTime(new Date('2026-06-15T14:00:00Z'))
    h.loadAiConfig.mockResolvedValue(
      aiConfig({
        businessHoursEnabled: true,
        timezone: 'America/Caracas',
        businessHours: {
          ...DEFAULT_BUSINESS_HOURS,
          mon: { enabled: true, start: '14:00', end: '18:00' },
        },
      }),
    )

    const outcome = await dispatchInboundToAiReply(ARGS)

    expect(outcome).toMatchObject({ replied: false, reason: 'outside_hours' })
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.sendMessageToConversation).not.toHaveBeenCalled()
    // Ni siquiera reclama el lock ni el turno del bot.
    expect(h.state.rpcCalls).toHaveLength(0)
  })

  it('responde dentro del horario configurado', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-06-15T14:00:00Z'))
    h.loadAiConfig.mockResolvedValue(
      aiConfig({
        businessHoursEnabled: true,
        timezone: 'America/Caracas',
        businessHours: DEFAULT_BUSINESS_HOURS,
      }),
    )

    const outcome = await dispatchInboundToAiReply(ARGS)

    expect(outcome.reason).toBe('replied')
    expect(h.generateReply).toHaveBeenCalled()
  })

  it('ignora el horario cuando el interruptor esta apagado', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    // Domingo 10:00: con el horario por defecto estaria cerrado.
    vi.setSystemTime(new Date('2026-06-14T14:00:00Z'))
    h.loadAiConfig.mockResolvedValue(
      aiConfig({
        businessHoursEnabled: false,
        timezone: 'America/Caracas',
        businessHours: DEFAULT_BUSINESS_HOURS,
      }),
    )

    const outcome = await dispatchInboundToAiReply(ARGS)

    expect(outcome.reason).toBe('replied')
  })
})
