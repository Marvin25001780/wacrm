import { webchatAdmin } from './admin-client';

/**
 * Token del widget de webchat habilitado que se muestra en la landing
 * pública. Si hay más de uno (varias cuentas), usa el habilitado más
 * reciente. La landing solo necesita saber si existe un chat público;
 * nunca expone la lista de widgets.
 */
export async function getEnabledWebchatToken(): Promise<string | null> {
  try {
    const admin = webchatAdmin();
    const { data, error } = await admin
      .from('webchat_configs')
      .select('token')
      .eq('enabled', true)
      .order('updated_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) {
      console.error('[webchat] public token lookup error:', error.message);
      return null;
    }

    return typeof data?.token === 'string' ? data.token : null;
  } catch (err) {
    console.error('[webchat] public token lookup failed:', err);
    return null;
  }
}
