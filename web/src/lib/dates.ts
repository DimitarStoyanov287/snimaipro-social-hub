// Calendar helpers. All "days" are plain YYYY-MM-DD strings in Europe/Sofia.
const TZ = 'Europe/Sofia';

const ymdFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const hmFmt = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false });
const wallFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
});

export const sofiaYmd = (v: string | number | Date): string => ymdFmt.format(new Date(v));
export const sofiaHm = (v: string | number | Date): string => {
  const s = hmFmt.format(new Date(v));
  return s.startsWith('24') ? '00' + s.slice(2) : s;
};
export const todayYmd = () => sofiaYmd(Date.now());

function wallToMs(ms: number): number {
  const p = Object.fromEntries(wallFmt.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  const h = Number(p.hour) % 24;
  return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), h, Number(p.minute));
}

/** Sofia wall-clock date and time to an ISO instant. */
export function sofiaToIso(ymd: string, hm = '18:00'): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const [h, mi] = hm.split(':').map(Number);
  const wanted = Date.UTC(y, m - 1, d, h, mi);
  let guess = wanted;
  for (let i = 0; i < 3; i++) guess += wanted - wallToMs(guess);
  return new Date(guess).toISOString();
}

const utcNoon = (ymd: string) => {
  const [y, m, d] = ymd.split('-').map(Number);
  return Date.UTC(y, m - 1, d, 12);
};
export const addDays = (ymd: string, n: number): string => new Date(utcNoon(ymd) + n * 86400000).toISOString().slice(0, 10);
export const diffDays = (a: string, b: string): number => Math.round((utcNoon(a) - utcNoon(b)) / 86400000);
/** Monday = 0. */
export const weekdayOf = (ymd: string): number => (new Date(utcNoon(ymd)).getUTCDay() + 6) % 7;
export const startOfWeek = (ymd: string): string => addDays(ymd, -weekdayOf(ymd));
export const startOfMonth = (ymd: string): string => ymd.slice(0, 8) + '01';
export function addMonths(ymd: string, n: number): string {
  const [y, m] = ymd.split('-').map(Number);
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}-01`;
}

/** Weeks (arrays of 7 days, Monday first) covering the month of `ymd`. */
export function monthWeeks(ymd: string): string[][] {
  const first = startOfMonth(ymd);
  const next = addMonths(first, 1);
  const weeks: string[][] = [];
  let cur = startOfWeek(first);
  while (cur < next) {
    weeks.push(Array.from({ length: 7 }, (_, i) => addDays(cur, i)));
    cur = addDays(cur, 7);
  }
  return weeks;
}

const monthName = new Intl.DateTimeFormat('bg-BG', { timeZone: 'UTC', month: 'long', year: 'numeric' });
const dayLong = new Intl.DateTimeFormat('bg-BG', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
const dayShort = new Intl.DateTimeFormat('bg-BG', { timeZone: 'UTC', day: 'numeric', month: 'short' });
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
export const fmtMonth = (ymd: string) => cap(monthName.format(new Date(utcNoon(ymd))));
export const fmtDayLong = (ymd: string) => cap(dayLong.format(new Date(utcNoon(ymd))));
export const fmtDayShort = (ymd: string) => dayShort.format(new Date(utcNoon(ymd)));
export const dayNum = (ymd: string) => Number(ymd.slice(8, 10));
