import { NextResponse } from 'next/server';

import { requireRole, toErrorResponse } from '@/lib/auth/account';
import {
  CONVERSATION_SELECT,
  normalizeConversation,
} from '@/lib/inbox/conversations';
import { SendMessageError } from '@/lib/whatsapp/send-message';
import { resolveConversationByPhone } from '@/lib/whatsapp/resolve-conversation';
import { isValidSmsPhone, normalizeSmsPhone } from '@/lib/sms/phone';
import { resolveSmsConversation } from '@/lib/sms/persist';
import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * GET /api/cobranza/whatsapp/chat?debtor_id=…&create=1
 *
 * Devuelve el hilo COMPLETO del deudor para embeber el mismo
 * `MessageThread` de la bandeja de entrada dentro de la consola:
 *
 *   target        contacto/teléfono/estado de la línea (RPC 127)
 *   conversation  fila de `conversations` con su contacto y etiquetas
 *
 * Sin `create=1` la ruta es de solo lectura: si el deudor todavía no
 * tiene un hilo de WhatsApp devuelve `conversation: null` y la consola
 * muestra el botón "Abrir conversación". Con `create=1` se resuelve (o
 * crea) el contacto y el hilo con el mismo camino que usa el envío
 * (`resolveConversationByPhone`), así el hilo que se abre aquí es el
 * mismo que aparecerá en la bandeja de entrada.
 */
export async function GET(request: Request) {
  try {
    const ctx = await requireRole('agent');
    const url = new URL(request.url);
    const debtorId = url.searchParams.get('debtor_id');
    const create = url.searchParams.get('create') === '1';
    const conversationParam = url.searchParams.get('conversation_id');
    // La consola reutiliza la misma bandeja para responder SMS. Solo
    // SMS y WhatsApp tienen envío propio desde aquí; el resto de canales
    // se siguen abriendo por `conversation_id`.
    const channel = url.searchParams.get('channel') === 'sms' ? 'sms' : 'whatsapp';

    if (!debtorId || !isUuid(debtorId)) {
      return NextResponse.json(
        { error: 'Falta el deudor o el identificador no es válido.' },
        { status: 400 }
      );
    }
    if (conversationParam && !isUuid(conversationParam)) {
      return NextResponse.json(
        { error: 'La conversación indicada no es válida.' },
        { status: 400 }
      );
    }

    const targetResult = await ctx.supabase.rpc('collection_whatsapp_target', {
      p_debtor_id: debtorId,
    });
    if (targetResult.error) return rpcErrorResponse(targetResult.error);

    const target = firstRow(targetResult.data) as
      | {
          debtor_id: string;
          account_id: string;
          contact_id: string | null;
          conversation_id: string | null;
          display_name: string;
          phone: string | null;
          phone_e164: string | null;
          whatsapp_configured: boolean;
          whatsapp_connected: boolean;
        }
      | null;

    if (!target) {
      return NextResponse.json(
        { error: 'Deudor no encontrado.' },
        { status: 404 }
      );
    }
    if (target.account_id !== ctx.accountId) {
      return NextResponse.json(
        { error: 'No perteneces a este negocio.' },
        { status: 403 }
      );
    }

    // Cambio de canal dentro del hilo del deudor: el selector de la
    // bandeja manda el id de la conversación de otro canal del MISMO
    // contacto. Se valida contra el contacto del deudor para no abrir
    // hilos de otra persona.
    if (conversationParam) {
      if (!target.contact_id) {
        return NextResponse.json(
          { error: 'El deudor no tiene un contacto vinculado.' },
          { status: 404 }
        );
      }

      const selected = await loadConversation(
        ctx.supabase,
        conversationParam,
        target.contact_id
      );
      if (!selected) {
        return NextResponse.json(
          { error: 'Esa conversación no pertenece a este contacto.' },
          { status: 404 }
        );
      }

      return NextResponse.json({ target, conversation: selected });
    }

    let conversationId: string | null = target.conversation_id;

    // SMS: el hilo es (contacto + canal), no el de WhatsApp. Se busca el
    // existente y solo se crea si el agente lo pidió explícitamente.
    if (channel === 'sms') {
      conversationId = null;
      const smsPhone = normalizeSmsPhone(target.phone_e164 ?? target.phone);
      const smsValid = isValidSmsPhone(smsPhone);
      const invalidPhoneResponse = () =>
        NextResponse.json(
          {
            error:
              'El deudor no tiene un teléfono válido para SMS. Corrige el número en la ficha.',
          },
          { status: 400 }
        );

      if (target.contact_id) {
        const { data: existing } = await ctx.supabase
          .from('conversations')
          .select('id')
          .eq('account_id', ctx.accountId)
          .eq('contact_id', target.contact_id)
          .eq('channel', 'sms')
          .maybeSingle();
        conversationId = (existing?.id as string | undefined) ?? null;

        if (!conversationId && create) {
          if (!smsValid) return invalidPhoneResponse();

          const { data: created, error: createErr } = await ctx.supabase
            .from('conversations')
            .insert({
              account_id: ctx.accountId,
              user_id: ctx.userId,
              contact_id: target.contact_id,
              channel: 'sms',
              external_contact_id: smsPhone,
            })
            .select('id')
            .single();

          if (createErr || !created) {
            // Carrera con otra pestaña que acaba de abrir el mismo hilo.
            const { data: raced } = await ctx.supabase
              .from('conversations')
              .select('id')
              .eq('account_id', ctx.accountId)
              .eq('contact_id', target.contact_id)
              .eq('channel', 'sms')
              .maybeSingle();
            if (!raced?.id) {
              console.error(
                '[cobranza/whatsapp/chat] sms conversation create',
                createErr?.message
              );
              return NextResponse.json(
                { error: 'No se pudo abrir el hilo de SMS.' },
                { status: 500 }
              );
            }
            conversationId = raced.id as string;
          } else {
            conversationId = created.id as string;
          }
        }
      } else if (create) {
        // El deudor aún no tiene contacto vinculado: se resuelve (o crea)
        // el contacto por su teléfono igual que hace el webhook SMS y se
        // enlaza al deudor para que el hilo quede compartido con la bandeja.
        if (!smsValid) return invalidPhoneResponse();
        try {
          const resolved = await resolveSmsConversation(
            ctx.supabase,
            ctx.accountId,
            ctx.userId,
            smsPhone,
            target.display_name
          );
          await ctx.supabase
            .from('collection_debtors')
            .update({ contact_id: resolved.contactId })
            .eq('id', debtorId)
            .eq('account_id', ctx.accountId);
          conversationId = resolved.conversationId;
        } catch (err) {
          console.error(
            '[cobranza/whatsapp/chat] sms resolve',
            err instanceof Error ? err.message : err
          );
          return NextResponse.json(
            { error: 'No se pudo abrir el hilo de SMS.' },
            { status: 500 }
          );
        }
      }
    } else if (!conversationId && create) {
      if (!target.phone_e164) {
        return NextResponse.json(
          {
            error:
              'El deudor no tiene un teléfono válido para WhatsApp. Corrige el número en la ficha.',
          },
          { status: 400 }
        );
      }
      if (!target.whatsapp_configured) {
        return NextResponse.json(
          {
            error:
              'La cuenta no tiene una línea de WhatsApp configurada. Configúrala en Ajustes → WhatsApp.',
            code: 'whatsapp_not_configured',
          },
          { status: 409 }
        );
      }

      try {
        const resolved = await resolveConversationByPhone(
          ctx.supabase,
          ctx.accountId,
          target.phone_e164,
          target.display_name
        );
        conversationId = resolved.conversationId;

        if (!target.contact_id) {
          await ctx.supabase
            .from('collection_debtors')
            .update({ contact_id: resolved.contactId })
            .eq('id', debtorId)
            .eq('account_id', ctx.accountId);
        }
      } catch (err) {
        if (err instanceof SendMessageError) {
          return NextResponse.json(
            { error: err.message, code: err.code },
            { status: err.status }
          );
        }
        throw err;
      }
    }

    const conversation = conversationId
      ? await loadConversation(ctx.supabase, conversationId)
      : null;

    return NextResponse.json({ target, conversation });
  } catch (err) {
    return toErrorResponse(err);
  }
}

async function loadConversation(
  supabase: SupabaseClient,
  conversationId: string,
  contactId?: string
) {
  let query = supabase
    .from('conversations')
    .select(CONVERSATION_SELECT)
    .eq('id', conversationId);

  if (contactId) query = query.eq('contact_id', contactId);

  const { data, error } = await query.maybeSingle();

  if (error) {
    console.error('[cobranza/whatsapp/chat] conversation', error.message);
    return null;
  }
  if (!data) return null;

  return normalizeConversation(
    data as Parameters<typeof normalizeConversation>[0]
  );
}

function firstRow(data: unknown): Record<string, unknown> | null {
  if (Array.isArray(data)) return (data[0] as Record<string, unknown>) ?? null;
  if (data && typeof data === 'object') return data as Record<string, unknown>;
  return null;
}

function rpcErrorResponse(error: { code?: string; message?: string }) {
  const message = error.message ?? 'No se pudo leer el contexto de WhatsApp.';

  if (
    error.code === '42883' ||
    error.code === 'PGRST202' ||
    error.code === 'PGRST205'
  ) {
    return NextResponse.json(
      {
        error:
          'Falta aplicar la migración 127_collection_whatsapp.sql para usar WhatsApp en la consola.',
        migration: '127',
      },
      { status: 409 }
    );
  }
  if (error.code === '42501') {
    return NextResponse.json({ error: message }, { status: 403 });
  }
  if (error.code === 'P0002') {
    return NextResponse.json(
      { error: 'Deudor no encontrado.' },
      { status: 404 }
    );
  }
  return NextResponse.json({ error: message }, { status: 400 });
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    value.trim()
  );
}
