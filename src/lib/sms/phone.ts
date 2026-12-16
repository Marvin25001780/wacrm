// ============================================================
// Teléfonos para SMS.
//
// Los contactos y los deudores guardan el número tal como lo cargó
// quien lo creó: "+584141234567", "04141234567", "4141234567" o con
// espacios/guiones. textbee exige un número internacional limpio y el
// envío rechazaba los formatos locales como "inválidos", aunque el
// número fuera correcto. Esta es la única normalización que usan el
// envío, la persistencia y la bandeja.
//
// Venezuela (+58) es el país por defecto del producto: un número con
// 0 de trunk (0414…) o de 10 dígitos (414…) se convierte a +58…
// ============================================================

export const SMS_DEFAULT_COUNTRY_CODE = "58";

/** Deja solo dígitos. Nunca devuelve null. */
export function smsDigits(value: string | null | undefined): string {
  return (value ?? "").replace(/\D/g, "");
}

/**
 * Normaliza a E.164 (`+<dígitos>`). Devuelve "" cuando no hay dígitos.
 *
 * Reglas, en orden:
 *   "00..."            se trata como prefijo internacional
 *   "58..."            ya trae país; si sigue un 0 de trunk se quita
 *   "+..."             se respeta, salvo el caso mal formado "+0…"
 *                      (contactos guardados como "+0422…"), que se
 *                      trata como local con trunk
 *   "0..."             se quita el 0 de trunk y se antepone el país
 *   "414..." (10)      número local sin país
 *   resto              se antepone "+" a los dígitos
 */
export function normalizeSmsPhone(
  phone: string | null | undefined,
  countryCode: string = SMS_DEFAULT_COUNTRY_CODE,
): string {
  const raw = (phone ?? "").trim();
  if (!raw) return "";

  let digits = smsDigits(raw);
  if (!digits) return "";

  if (digits.startsWith("00")) {
    digits = digits.replace(/^0+/, "");
  }
  if (!digits) return "";

  if (digits.startsWith(countryCode)) {
    const rest = digits.slice(countryCode.length);
    if (rest.startsWith("0")) {
      const withoutTrunk = rest.replace(/^0+/, "");
      if (withoutTrunk.length >= 9) return `+${countryCode}${withoutTrunk}`;
    }
    if (rest.length >= 9) return `+${countryCode}${rest}`;
  }

  if (digits.startsWith("0")) {
    const withoutTrunk = digits.replace(/^0+/, "");
    if (withoutTrunk.length >= 9) return `+${countryCode}${withoutTrunk}`;
    return `+${digits}`;
  }

  if (digits.length === 10) return `+${countryCode}${digits}`;

  return `+${digits}`;
}

/** E.164 de 7 a 15 dígitos, empezando por un dígito distinto de 0. */
export function isValidSmsPhone(phone: string | null | undefined): boolean {
  return /^\+[1-9]\d{6,14}$/.test((phone ?? "").trim());
}

/** Normaliza y valida en un solo paso. */
export function toSmsE164(
  phone: string | null | undefined,
  countryCode: string = SMS_DEFAULT_COUNTRY_CODE,
): string | null {
  const normalized = normalizeSmsPhone(phone, countryCode);
  return isValidSmsPhone(normalized) ? normalized : null;
}
