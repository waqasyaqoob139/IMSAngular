/** Standard display format: 03-07-2026 */
export const APP_DISPLAY_DATE = 'dd-MM-yyyy';

const OPEN_BUSINESS_DAY_KEY = 'ims.openBusinessDate';

function calendarTodayIso(): string {
  return toIsoDateParts(new Date());
}

/** Day the shop screen was opened. Cleared when that window is closed. */
function captureOpenBusinessDay(): string {
  try {
    const existing = sessionStorage.getItem(OPEN_BUSINESS_DAY_KEY);
    if (existing && /^\d{4}-\d{2}-\d{2}$/.test(existing)) return existing;
    const today = calendarTodayIso();
    sessionStorage.setItem(OPEN_BUSINESS_DAY_KEY, today);
    return today;
  } catch {
    return calendarTodayIso();
  }
}

let keepBusinessDateUntilRestart = true;
let openBusinessDay = captureOpenBusinessDay();

/** When on, sale, purchase, stock, and profit stay on the day the app was opened until it is closed. */
export function setKeepBusinessDateUntilRestart(enabled: boolean): void {
  keepBusinessDateUntilRestart = enabled;
  if (enabled) openBusinessDay = captureOpenBusinessDay();
}

export function todayIsoDate(): string {
  return keepBusinessDateUntilRestart ? openBusinessDay : calendarTodayIso();
}

/** Value for HTML &lt;input type="datetime-local"&gt; on the open business day. */
export function todayDateTimeLocal(): string {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  return `${todayIsoDate()}T${hh}:${mm}`;
}

/** Business calendar day in Pakistan (UTC+5), or the frozen open day when that setting is on. */
export function businessTodayIsoDate(): string {
  if (keepBusinessDateUntilRestart) return openBusinessDay;
  const pk = new Date(Date.now() + 5 * 60 * 60 * 1000);
  return `${pk.getUTCFullYear()}-${String(pk.getUTCMonth() + 1).padStart(2, '0')}-${String(pk.getUTCDate()).padStart(2, '0')}`;
}

function toIsoDateParts(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function formatAppDate(value: string | Date | null | undefined): string {
  if (value == null || value === '') return '—';

  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return '—';
    return toDisplayDateParts(value.getDate(), value.getMonth() + 1, value.getFullYear());
  }

  const str = String(value).trim();
  const dmy = str.match(/^(\d{2})-(\d{2})-(\d{4})$/);
  if (dmy) return str;

  const iso = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[3]}-${iso[2]}-${iso[1]}`;

  const d = parseApiDateTime(str);
  if (!Number.isNaN(d.getTime())) {
    return toDisplayDateParts(d.getDate(), d.getMonth() + 1, d.getFullYear());
  }

  return str;
}

export function formatAppDateTime(value: string | Date | null | undefined): string {
  if (value == null || value === '') return '—';

  const str = typeof value === 'string' ? value.trim() : '';
  const d = value instanceof Date ? value : str ? parseApiDateTime(str) : new Date(NaN);
  if (Number.isNaN(d.getTime())) return formatAppDate(str);

  const hours = d.getHours();
  const mins = String(d.getMinutes()).padStart(2, '0');
  const ampm = hours >= 12 ? 'PM' : 'AM';
  const h12 = String(hours % 12 || 12).padStart(2, '0');
  return `${formatAppDate(d)} ${h12}:${mins} ${ampm}`;
}

export function formatAppDateLong(d?: Date): string {
  const date = d ?? isoToLocalDate(todayIsoDate()) ?? new Date();
  const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  return `${weekdays[date.getDay()]}, ${formatAppDate(date)}`;
}

/** Parse yyyy-MM-dd as a local calendar date (no UTC shift). */
export function isoToLocalDate(iso: string): Date | null {
  const match = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const d = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Value for HTML &lt;input type="date"&gt; (always yyyy-MM-dd). */
export function toIsoDateForInput(value: string | Date | null | undefined): string {
  if (value == null || value === '') return todayIsoDate();

  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return todayIsoDate();
    return toIsoDateParts(value);
  }

  const str = String(value).trim();
  const iso = str.match(/^(\d{4}-\d{2}-\d{2})/);
  if (iso) return iso[1];

  const dmy = str.match(/^(\d{2})-(\d{2})-(\d{4})$/);
  if (dmy) return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;

  const d = str.includes('T') ? parseApiDateTime(str) : new Date(str);
  if (!Number.isNaN(d.getTime())) return toIsoDateParts(d);

  return todayIsoDate();
}

function toDisplayDateParts(day: number, month: number, year: number): string {
  return `${String(day).padStart(2, '0')}-${String(month).padStart(2, '0')}-${year}`;
}

/** API datetimes are stored in UTC; display in Pakistan time (UTC+5). */
export function parseApiDateTime(value: string): Date {
  const s = value.trim();
  if (/Z$|[+-]\d{2}:\d{2}$/.test(s)) {
    return new Date(s);
  }
  if (s.includes('T')) {
    const utcMs = Date.parse(`${s}Z`);
    if (!Number.isNaN(utcMs)) {
      return new Date(utcMs);
    }
  }
  return new Date(s);
}
