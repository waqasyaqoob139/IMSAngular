/** First letter of each word capital, remaining letters small. */
export function toWordTitleCase(value: string): string {
  let out = '';
  let capitalizeNext = true;
  for (const ch of value) {
    if (isWordSeparator(ch)) {
      out += ch;
      capitalizeNext = true;
      continue;
    }
    if (capitalizeNext) {
      out += ch.toUpperCase();
      capitalizeNext = false;
    } else {
      out += ch.toLowerCase();
    }
  }
  return out;
}

function isWordSeparator(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '-' || ch === '/' || ch === '\\';
}

const SKIP_INPUT_TYPES = new Set([
  'email',
  'password',
  'number',
  'tel',
  'url',
  'search',
  'hidden',
  'checkbox',
  'radio',
  'file',
  'date',
  'datetime-local',
  'time',
  'month',
  'week',
  'color',
  'range',
  'button',
  'submit',
  'reset'
]);

const SKIP_FIELD_KEYS = new Set([
  'barcode',
  'sku',
  'serial',
  'serialno',
  'shortkey',
  'shortname',
  'poskey',
  'username',
  'password',
  'currentpassword',
  'newpassword',
  'confirmpassword',
  'email',
  'phone',
  'mobile',
  'employeecode',
  'nationalid',
  'cnic',
  'bankaccountno',
  'accountno',
  'accountnumber',
  'referencenumber',
  'iban',
  'ntn',
  'gst',
  'otp',
  'pin'
]);

const SKIP_FIELD_RE =
  /(email|password|username|phone|mobile|barcode|sku|serial|shortkey|shortname|poskey|code|accountno|nationalid|referencenumber|iban|cnic|ntn)$/i;

export function shouldTitleCaseTextField(el: HTMLInputElement | HTMLTextAreaElement): boolean {
  if (el.readOnly || el.disabled) return false;
  if (el.closest('[data-skip-title-case], .login-page')) return false;
  if (el.closest('[data-enter-search], .product-filters, .report-workspace__toolbar-filters, .toolbar')) {
    return false;
  }
  if (el.closest('app-searchable-select, .searchable-select__panel, .product-browse')) return false;
  if (el.classList.contains('txn-list-search')) return false;

  if (el instanceof HTMLInputElement) {
    const type = (el.type || 'text').toLowerCase();
    if (SKIP_INPUT_TYPES.has(type)) return false;
    const mode = (el.inputMode || '').toLowerCase();
    if (mode === 'decimal' || mode === 'numeric' || mode === 'tel' || mode === 'email') return false;
    if (el.maxLength === 1) return false;
  }

  const keys = fieldKeys(el);
  if (keys.some(k => SKIP_FIELD_KEYS.has(k) || SKIP_FIELD_RE.test(k))) return false;
  return true;
}

function fieldKeys(el: HTMLInputElement | HTMLTextAreaElement): string[] {
  const raw = [
    el.name,
    el.id,
    el.getAttribute('formcontrolname'),
    el.getAttribute('ng-reflect-name'),
    el.autocomplete
  ];
  return raw
    .map(v => String(v || '').trim().toLowerCase().replace(/[^a-z0-9]/g, ''))
    .filter(Boolean);
}
