/**
 * Exact fixed-point monetary & quantity arithmetic using integer minor units (BigInt).
 * Prevents IEEE-754 floating-point drift on financial ledger calculations, payments, and GST.
 */

const MONEY_SCALE = 100n; // 2 decimal places (paisa)
const QTY_SCALE = 1000n; // 3 decimal places

function parseScaledInt(value: number | string | null | undefined, scaleDigits: number): bigint {
  if (value === null || value === undefined || value === '') {
    return 0n;
  }
  const raw = typeof value === 'number' ? value.toFixed(scaleDigits + 2) : String(value).trim();
  const normalized = raw.replace(/,/g, '');
  const negative = normalized.startsWith('-');
  const unsigned = negative ? normalized.slice(1) : normalized;
  const parts = unsigned.split('.');
  if (
    parts.length > 2 ||
    parts[0].length === 0 ||
    !/^\d+$/.test(parts[0]) ||
    (parts[1] !== undefined && (parts[1].length === 0 || !/^\d+$/.test(parts[1])))
  ) {
    throw new Error(`Invalid numeric financial value: ${String(value)}`);
  }

  const wholePart = parts[0];
  const fracPart = parts[1] ?? '';
  const paddedFrac = (fracPart + '0'.repeat(scaleDigits + 1)).slice(0, scaleDigits);
  const roundingDigit = Number((fracPart + '0'.repeat(scaleDigits + 1))[scaleDigits] ?? '0');

  let minor = BigInt(wholePart) * 10n ** BigInt(scaleDigits) + BigInt(paddedFrac);
  // Half-to-even (banker's rounding) on extra precision digit
  if (roundingDigit > 5 || (roundingDigit === 5 && minor % 2n === 1n)) {
    minor += 1n;
  }
  return negative ? -minor : minor;
}

function formatScaledInt(minor: bigint, scale: bigint, decimals: number): string {
  const negative = minor < 0n;
  const abs = negative ? -minor : minor;
  const whole = abs / scale;
  const frac = (abs % scale).toString().padStart(decimals, '0');
  return `${negative ? '-' : ''}${whole.toString()}.${frac}`;
}

export function toPaisa(value: number | string | null | undefined): bigint {
  return parseScaledInt(value, 2);
}

export function fromPaisa(paisa: bigint): string {
  return formatScaledInt(paisa, MONEY_SCALE, 2);
}

export function paisaToNumber(paisa: bigint): number {
  return Number(paisa) / 100;
}

export function toMoneyString(value: number | string | null | undefined): string {
  return fromPaisa(toPaisa(value));
}

export function sumMoneyStrings(values: (number | string | null | undefined)[]): string {
  let total = 0n;
  for (const val of values) {
    total += toPaisa(val);
  }
  return fromPaisa(total);
}

export function addMoney(a: number | string | null | undefined, b: number | string | null | undefined): string {
  return fromPaisa(toPaisa(a) + toPaisa(b));
}

export function subtractMoney(a: number | string | null | undefined, b: number | string | null | undefined): string {
  return fromPaisa(toPaisa(a) - toPaisa(b));
}

export function toMilliQty(value: number | string | null | undefined): bigint {
  return parseScaledInt(value, 3);
}

export function toQtyString(value: number | string | null | undefined): string {
  return formatScaledInt(toMilliQty(value), QTY_SCALE, 3);
}

export function fromNumeric(value: string | number | null | undefined): number {
  if (value === null || value === undefined || value === '') return 0;
  return typeof value === 'number' ? value : Number(value);
}

/**
 * Enforces the immutable double-entry invariant: Total Debits === Total Credits,
 * zero negative entries, and no mixed debit+credit on the same line.
 */
export function assertBalancedJournalLines(
  lines: readonly { debit: number | string; credit: number | string }[]
): { totalDebit: string; totalCredit: string; totalDebitPaisa: bigint } {
  if (lines.length < 2) {
    throw new Error('Double-entry financial journal transaction must contain at least 2 lines.');
  }

  let totalDebitPaisa = 0n;
  let totalCreditPaisa = 0n;

  for (const line of lines) {
    const debit = toPaisa(line.debit);
    const credit = toPaisa(line.credit);
    if (debit < 0n || credit < 0n) {
      throw new Error('Financial journal line cannot have negative debit or credit amounts.');
    }
    if (debit > 0n && credit > 0n) {
      throw new Error('Financial journal line cannot have both non-zero debit and credit amounts.');
    }
    if (debit === 0n && credit === 0n) {
      throw new Error('Financial journal line must have a non-zero debit or credit.');
    }
    totalDebitPaisa += debit;
    totalCreditPaisa += credit;
  }

  if (totalDebitPaisa <= 0n || totalDebitPaisa !== totalCreditPaisa) {
    throw new Error(
      `Double-entry imbalance: total debits (${fromPaisa(totalDebitPaisa)}) !== total credits (${fromPaisa(totalCreditPaisa)})`
    );
  }

  return {
    totalDebit: fromPaisa(totalDebitPaisa),
    totalCredit: fromPaisa(totalCreditPaisa),
    totalDebitPaisa,
  };
}
