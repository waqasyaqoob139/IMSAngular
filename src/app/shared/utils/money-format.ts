/**
 * Money boxes stay as typed.
 * 3000 stays 3000. 2000.29, 2.4, and 6.32 keep their decimals.
 * .00 is never added on its own.
 */

/**
 * Commas in pasted text are thousands separators (5,100 = 5100).
 * A comma is a decimal mark only when the last group is 1–2 digits (12,50 = 12.50).
 * A single comma used to be treated as a decimal, so 5,100 became 5.10 on blur.
 */
function normalizeMoneyText(raw: string): string {
  const text = raw.trim();
  const hasComma = text.includes(',');
  const hasDot = text.includes('.');

  if (hasComma && hasDot) {
    const lastComma = text.lastIndexOf(',');
    const lastDot = text.lastIndexOf('.');
    if (lastComma > lastDot) {
      return text.replace(/\./g, '').replace(',', '.');
    }
    return text.replace(/,/g, '');
  }

  if (!hasComma) return text;

  if (/^-?\d{1,3}(,\d{3})+$/.test(text)) {
    return text.replace(/,/g, '');
  }

  if (/^-?\d{1,3}(,\d{3})*,\d{1,2}$/.test(text) || /^-?\d+,\d{1,2}$/.test(text)) {
    const lastComma = text.lastIndexOf(',');
    return `${text.slice(0, lastComma).replace(/,/g, '')}.${text.slice(lastComma + 1)}`;
  }

  return text.replace(/,/g, '');
}

export function parseMoneyInput(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (value == null) return null;
  const text = normalizeMoneyText(String(value));
  if (text === '' || text === '-' || text === '.' || text === '-.') return null;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * What the box shows after blur or when a value is loaded.
 * Whole amounts stay whole (3000). A real fraction stays (2.4, 6.32, 2000.29).
 */
export function formatMoneyInput(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '';
  const negative = value < 0;
  const cents = Math.round(Math.abs(value) * 100);
  if (cents === 0) return '0';
  const whole = Math.trunc(cents / 100);
  const frac = cents % 100;
  let body: string;
  if (frac === 0) body = String(whole);
  else if (frac % 10 === 0) body = `${whole}.${frac / 10}`;
  else body = `${whole}.${String(frac).padStart(2, '0')}`;
  return `${negative ? '-' : ''}${body}`;
}

/**
 * While typing, keep the digits the user entered.
 * Do not insert thousands separators and do not append .00 — that made backspace jump.
 * A trailing dot or a typed zero after the dot is left alone until blur.
 */
export function formatMoneyLive(raw: string): string {
  const trimmed = raw.trim();
  const negative = trimmed.startsWith('-');
  let body = trimmed.replace(/-/g, '').replace(/[^\d.]/g, '');
  const dot = body.indexOf('.');
  if (dot >= 0) {
    const intPart = body.slice(0, dot);
    const dec = body.slice(dot + 1).replace(/\./g, '').slice(0, 2);
    body = `${intPart}.${dec}`;
  }

  if (!body) return negative ? '-' : '';

  const [intRaw, dec] = body.split('.');
  const intDigits = intRaw.replace(/^0+(?=\d)/, '');
  const shownInt = intDigits || (dec !== undefined ? '0' : '');
  if (!shownInt) return negative ? '-' : '';

  let shown = shownInt;
  if (dec !== undefined) shown = `${shownInt}.${dec}`;
  return `${negative ? '-' : ''}${shown}`;
}

export function moneyCaret(formatted: string, significantBeforeCaret: number): number {
  if (significantBeforeCaret <= 0) return formatted.startsWith('-') ? 1 : 0;
  let seen = 0;
  for (let i = 0; i < formatted.length; i++) {
    if (/[\d.]/.test(formatted[i])) seen++;
    if (seen === significantBeforeCaret) return i + 1;
  }
  return formatted.length;
}

export function significantCount(text: string): number {
  return text.replace(/[^\d.]/g, '').length;
}

