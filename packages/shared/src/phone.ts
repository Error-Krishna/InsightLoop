/**
 * Normalizes phone numbers for WhatsApp Cloud API / OpenWA dispatch and lookup.
 * Preserves existing Indian 10-digit / 0-prefixed / 91-prefixed normalization rules.
 */
export function normalizePhoneNumber(rawPhone?: string | null): string {
  const digits = (rawPhone || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('91') && digits.length === 12) return digits;
  if (digits.startsWith('0') && digits.length === 11) return '91' + digits.slice(1);
  if (digits.length === 10) return '91' + digits;
  return digits;
}
