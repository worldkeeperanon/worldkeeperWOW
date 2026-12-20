// The world calendar: how days are named in a universe, and the clock of each chat.
//
// A date is stored as ONE whole number, the "day number", so moving time forward is
// simple addition (+1 = tomorrow) whatever the calendar looks like. This file turns
// day numbers into dates people can read, and back.
//
//  * The real calendar (for stories set in our world, like a school in Tokyo in 2018 or
//    a city in 2077): day 0 is 1 January 1970, the same count computers use.
//  * A custom calendar (for made-up worlds): your own months, each with a number of
//    days and a season, and your own weekday names. Day 0 is the first day of year 0.
//
// Shared by the main process (the narrator's prompt, saving) and the screens.

export type CalendarStyle = 'real' | 'custom'

export interface CalendarMonth {
  name: string
  days: number
  /** The season this month is in, e.g. "winter". */
  season: string
}

/** A festival or special day that comes back every year. */
export interface Festival {
  id: string
  name: string
  /** 1-based month. */
  month: number
  /** 1-based day of the month it starts on. */
  day: number
  /** How many days it lasts (1 = a single day). */
  days: number
  /** A line for the narrator: what people do, how it feels. */
  about: string
}

export interface CalendarConfig {
  style: CalendarStyle
  /** Custom calendars only. */
  months: CalendarMonth[]
  /** Custom calendars only. Empty = the world has no weekday names. */
  weekdays: string[]
  /** Shown after the year, e.g. "AR" gives "Year 412 AR". Empty = none. */
  yearSuffix: string
  /** Real calendar only: seasons of the southern half of the world (summer in December). */
  southern: boolean
  /** The date a new chat starts on. */
  startDay: number
  festivals: Festival[]
  /** False until you have looked at the Calendar page and saved it once. */
  configured: boolean
}

// ------------------------------------------------------------------ time of day

export const TIMES_OF_DAY = ['dawn', 'morning', 'midday', 'afternoon', 'evening', 'night', 'late night'] as const
export type TimeOfDay = (typeof TIMES_OF_DAY)[number]

export const TIME_LABELS: Record<TimeOfDay, string> = {
  dawn: 'Dawn',
  morning: 'Morning',
  midday: 'Midday',
  afternoon: 'Afternoon',
  evening: 'Evening',
  night: 'Night',
  'late night': 'Late night'
}

/** Reads a time of day typed by you or the AI ("noon", "Late Night", "dusk"...). Null if it is not one. */
export function parseTimeOfDay(text: string | undefined | null): TimeOfDay | null {
  const t = String(text ?? '')
    .trim()
    .toLowerCase()
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^(the|early|late in the|in the)\s+(?=\w)/, (m) => (m.startsWith('late') ? m : ''))
  if (!t) return null
  if ((TIMES_OF_DAY as readonly string[]).includes(t)) return t as TimeOfDay
  const aliases: Record<string, TimeOfDay> = {
    sunrise: 'dawn',
    daybreak: 'dawn',
    'first light': 'dawn',
    'early morning': 'dawn',
    am: 'morning',
    noon: 'midday',
    lunchtime: 'midday',
    'mid day': 'midday',
    'late morning': 'midday',
    'late afternoon': 'afternoon',
    pm: 'afternoon',
    dusk: 'evening',
    sunset: 'evening',
    twilight: 'evening',
    'early evening': 'evening',
    nightfall: 'night',
    'late evening': 'night',
    midnight: 'late night',
    'small hours': 'late night',
    'the small hours': 'late night',
    'before dawn': 'late night'
  }
  return aliases[t] ?? null
}

// ------------------------------------------------------------------ calendars

/** Ready-made months for a made-up world (each 30 days, so a year is 360 days). */
export const FANTASY_MONTHS: CalendarMonth[] = [
  { name: 'Deepwinter', days: 30, season: 'winter' },
  { name: 'Thawmoon', days: 30, season: 'winter' },
  { name: 'Seedtide', days: 30, season: 'spring' },
  { name: 'Blossomrise', days: 30, season: 'spring' },
  { name: 'Greenmonth', days: 30, season: 'spring' },
  { name: 'Highsun', days: 30, season: 'summer' },
  { name: 'Goldfield', days: 30, season: 'summer' },
  { name: 'Harvestmoon', days: 30, season: 'summer' },
  { name: 'Leaffall', days: 30, season: 'autumn' },
  { name: 'Mistmonth', days: 30, season: 'autumn' },
  { name: 'Frostcall', days: 30, season: 'autumn' },
  { name: 'Longnight', days: 30, season: 'winter' }
]
export const FANTASY_WEEKDAYS = ['Moonday', 'Embersday', 'Tideday', 'Rootsday', 'Starsday', 'Hearthday', 'Restday']

const REAL_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const REAL_WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const DAY_MS = 86_400_000

/** The day number of a real date (month and day 1-based). Works for any year, even 50 or -300. */
export function realDay(year: number, month: number, day: number): number {
  const d = new Date(0)
  d.setUTCFullYear(year, month - 1, day)
  return Math.round(d.getTime() / DAY_MS)
}

export function defaultCalendar(today = new Date()): CalendarConfig {
  return {
    style: 'real',
    months: FANTASY_MONTHS.map((m) => ({ ...m })),
    weekdays: [...FANTASY_WEEKDAYS],
    yearSuffix: '',
    southern: false,
    startDay: realDay(today.getUTCFullYear(), today.getUTCMonth() + 1, today.getUTCDate()),
    festivals: [],
    configured: false
  }
}

/** Fixes anything odd in a calendar (from an old file, or typed in) so the maths always works. */
export function cleanCalendar(input: Partial<CalendarConfig> | null | undefined): CalendarConfig {
  const base = defaultCalendar()
  const c = input ?? {}
  const text = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max) : '')
  const months = Array.isArray(c.months)
    ? c.months
        .slice(0, 24)
        .map((m) => ({
          name: text(m?.name, 40),
          days: Math.max(1, Math.min(100, Math.round(Number(m?.days) || 30))),
          season: text(m?.season, 30).toLowerCase()
        }))
        .filter((m) => m.name)
    : base.months
  const style: CalendarStyle = c.style === 'custom' ? 'custom' : 'real'
  const monthCount = style === 'real' ? 12 : Math.max(1, months.length)
  const festivals = Array.isArray(c.festivals)
    ? c.festivals
        .slice(0, 100)
        .map((f, i) => ({
          id: text(f?.id, 60) || `f${i}-${Date.now().toString(36)}`,
          name: text(f?.name, 80),
          month: Math.max(1, Math.min(monthCount, Math.round(Number(f?.month) || 1))),
          day: Math.max(1, Math.min(100, Math.round(Number(f?.day) || 1))),
          days: Math.max(1, Math.min(60, Math.round(Number(f?.days) || 1))),
          about: text(f?.about, 400)
        }))
        .filter((f) => f.name)
    : []
  return {
    style,
    months: months.length ? months : base.months,
    weekdays: Array.isArray(c.weekdays) ? c.weekdays.map((w) => text(w, 30)).filter(Boolean).slice(0, 14) : base.weekdays,
    yearSuffix: text(c.yearSuffix, 30),
    southern: c.southern === true,
    startDay: Number.isFinite(Number(c.startDay)) ? Math.round(Number(c.startDay)) : base.startDay,
    festivals,
    configured: c.configured === true
  }
}

export interface WorldDate {
  year: number
  /** 1-based. */
  month: number
  /** 1-based. */
  day: number
  monthName: string
  /** Null when the world has no weekday names. */
  weekday: string | null
  season: string
  /** How many days this month has. */
  monthDays: number
}

function yearLength(c: CalendarConfig): number {
  return c.months.reduce((n, m) => n + m.days, 0) || 360
}

function realSeason(month: number, southern: boolean): string {
  const north = ['winter', 'winter', 'spring', 'spring', 'spring', 'summer', 'summer', 'summer', 'autumn', 'autumn', 'autumn', 'winter'][month - 1]
  if (!southern) return north
  return ({ winter: 'summer', summer: 'winter', spring: 'autumn', autumn: 'spring' } as Record<string, string>)[north]
}

/** The date of a day number. */
export function dateOf(c: CalendarConfig, dayNumber: number): WorldDate {
  if (c.style === 'real') {
    const d = new Date(dayNumber * DAY_MS)
    const year = d.getUTCFullYear()
    const month = d.getUTCMonth() + 1
    return {
      year,
      month,
      day: d.getUTCDate(),
      monthName: REAL_MONTHS[month - 1],
      weekday: REAL_WEEKDAYS[d.getUTCDay()],
      season: realSeason(month, c.southern),
      monthDays: new Date(Date.UTC(year, month, 0)).getUTCDate()
    }
  }
  const len = yearLength(c)
  const year = Math.floor(dayNumber / len)
  let rest = dayNumber - year * len
  let month = 0
  while (month < c.months.length - 1 && rest >= c.months[month].days) {
    rest -= c.months[month].days
    month++
  }
  const m = c.months[month]
  const weekday = c.weekdays.length ? c.weekdays[((dayNumber % c.weekdays.length) + c.weekdays.length) % c.weekdays.length] : null
  return { year, month: month + 1, day: rest + 1, monthName: m.name, weekday, season: m.season, monthDays: m.days }
}

/** The day number of a date. Days past the end of the month roll into the next. */
export function dayOf(c: CalendarConfig, year: number, month: number, day: number): number {
  if (c.style === 'real') return realDay(year, month, day)
  const m = Math.max(1, Math.min(c.months.length, month))
  let n = year * yearLength(c)
  for (let i = 0; i < m - 1; i++) n += c.months[i].days
  return n + Math.max(1, day) - 1
}

/** How many months a year has. */
export function monthCount(c: CalendarConfig): number {
  return c.style === 'real' ? 12 : c.months.length
}

export function monthName(c: CalendarConfig, month: number): string {
  return c.style === 'real' ? REAL_MONTHS[month - 1] ?? '' : c.months[month - 1]?.name ?? ''
}

/** Weekday names in order, starting with the weekday of day 0's week, for a month grid. */
export function weekdayNames(c: CalendarConfig): string[] {
  return c.style === 'real' ? REAL_WEEKDAYS : c.weekdays
}

/** Which column of a week a day falls in (0 = first weekday), or 0 when there are no weekdays. */
export function weekdayIndex(c: CalendarConfig, dayNumber: number): number {
  if (c.style === 'real') return new Date(dayNumber * DAY_MS).getUTCDay()
  const n = c.weekdays.length
  return n ? ((dayNumber % n) + n) % n : 0
}

export function yearText(c: CalendarConfig, year: number): string {
  if (c.style === 'real') return `${year}${c.yearSuffix ? ` ${c.yearSuffix}` : ''}`
  return `Year ${year}${c.yearSuffix ? ` ${c.yearSuffix}` : ''}`
}

/** "Monday 4 June 2018" or "Moonday, 14 Frostcall, Year 412 AR". */
export function formatDate(c: CalendarConfig, dayNumber: number, opts: { weekday?: boolean; year?: boolean } = {}): string {
  const d = dateOf(c, dayNumber)
  const weekday = opts.weekday !== false && d.weekday ? d.weekday : ''
  const year = opts.year !== false ? yearText(c, d.year) : ''
  if (c.style === 'real') return [weekday, `${d.day} ${d.monthName}`, year].filter(Boolean).join(' ')
  return [weekday, `${d.day} ${d.monthName}`, year].filter(Boolean).join(', ')
}

/** "Evening, Monday 4 June 2018". */
export function formatClock(c: CalendarConfig, clock: { day: number; timeOfDay: TimeOfDay }): string {
  return `${TIME_LABELS[clock.timeOfDay]}, ${formatDate(c, clock.day)}`
}

// ------------------------------------------------------------------ festivals

/** Festivals happening on a day. */
export function festivalsOn(c: CalendarConfig, dayNumber: number): Festival[] {
  const { year } = dateOf(c, dayNumber)
  return c.festivals.filter((f) =>
    // This year's, or last year's if it runs over New Year.
    [year, year - 1].some((y) => {
      const start = dayOf(c, y, f.month, f.day)
      return dayNumber >= start && dayNumber < start + f.days
    })
  )
}

/** Festivals starting within the next `within` days (not counting today), soonest first. */
export function upcomingFestivals(c: CalendarConfig, dayNumber: number, within = 14): Array<{ festival: Festival; inDays: number }> {
  const { year } = dateOf(c, dayNumber)
  const out: Array<{ festival: Festival; inDays: number }> = []
  for (const f of c.festivals) {
    const starts = [year, year + 1].map((y) => dayOf(c, y, f.month, f.day)).filter((s) => s > dayNumber)
    const next = Math.min(...starts)
    if (Number.isFinite(next) && next - dayNumber <= within) out.push({ festival: f, inDays: next - dayNumber })
  }
  return out.sort((a, b) => a.inDays - b.inDays)
}

// ------------------------------------------------------------------ moving time

/**
 * Reads how many days passed, from you or the AI: "+1", "3", "two days", "a week",
 * "1 month". Empty or unreadable = 0. Kept within 0..3650 (time only moves forward;
 * go back with a checkpoint instead).
 */
export function parseDaysPassed(text: string | number | undefined | null, c?: CalendarConfig): number {
  if (typeof text === 'number') return clampDays(text)
  const t = String(text ?? '')
    .trim()
    .toLowerCase()
    .replace(/[−–—]/g, '-')
    .replace(/^a\s+(few|couple)(\s+of)?\s+/, '$1 ')
  if (!t) return 0
  const words: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, few: 3, several: 4, couple: 2 }
  const m = t.match(/^\+?\s*(-?\d+(?:\.\d+)?|[a-z]+)(?:\s+(?:of\s+)?([a-z]+))?/)
  if (!m) return 0
  const n = /^-?\d/.test(m[1]) ? Number(m[1]) : words[m[1]]
  if (n === undefined || !Number.isFinite(n)) return 0
  const unit = (m[2] ?? '').replace(/s$/, '')
  const monthDays = c && c.style === 'custom' ? Math.round(yearLength(c) / Math.max(1, c.months.length)) : 30
  const yearDays = c && c.style === 'custom' ? yearLength(c) : 365
  const mult = unit === 'week' ? 7 : unit === 'month' ? monthDays : unit === 'year' ? yearDays : unit === 'hour' || unit === 'minute' ? 0 : 1
  return clampDays(n * mult)
}

function clampDays(n: number): number {
  return Math.max(0, Math.min(3650, Math.round(n)))
}

/**
 * Moves a clock forward. With no days passed and a time EARLIER in the day than now
 * ("morning" when it is night), it must be the next day, so a day is added.
 */
export function advanceClock(
  now: { day: number; timeOfDay: TimeOfDay },
  change: { days: number; timeOfDay: TimeOfDay | null }
): { day: number; timeOfDay: TimeOfDay; rolledOver: boolean } {
  const to = change.timeOfDay ?? now.timeOfDay
  const rolledOver = change.days === 0 && change.timeOfDay !== null && TIMES_OF_DAY.indexOf(to) < TIMES_OF_DAY.indexOf(now.timeOfDay)
  return { day: now.day + change.days + (rolledOver ? 1 : 0), timeOfDay: to, rolledOver }
}

/** The next time of day ("Later"), moving to tomorrow's dawn after late night. */
export function laterToday(now: { day: number; timeOfDay: TimeOfDay }): { day: number; timeOfDay: TimeOfDay } {
  const i = TIMES_OF_DAY.indexOf(now.timeOfDay)
  return i >= TIMES_OF_DAY.length - 1 ? { day: now.day + 1, timeOfDay: 'dawn' } : { day: now.day, timeOfDay: TIMES_OF_DAY[i + 1] }
}

/** A short description of a time suggestion, e.g. "+2 days, morning". */
export function describeTimeChange(f: Record<string, string | undefined>): string {
  const days = parseDaysPassed(f.days)
  const tod = parseTimeOfDay(f.time_of_day)
  const parts = [days ? `+${days} day${days === 1 ? '' : 's'}` : '', tod ? TIME_LABELS[tod].toLowerCase() : '']
  return parts.filter(Boolean).join(', ') || 'no change'
}

/**
 * The look of the sky at each time of day, for visual novel mode: a colour laid over
 * the background picture. Null = leave the picture as it is.
 */
export const TIME_TINTS: Record<TimeOfDay, { color: string; opacity: number } | null> = {
  dawn: { color: '#ff9a8b', opacity: 0.16 },
  morning: null,
  midday: null,
  afternoon: { color: '#ffcf70', opacity: 0.08 },
  evening: { color: '#ff7a3d', opacity: 0.2 },
  night: { color: '#0b1a4a', opacity: 0.42 },
  'late night': { color: '#050a24', opacity: 0.55 }
}

/** Words in a background's note that say which time of day it shows. */
export function backgroundTime(label: string): TimeOfDay | null {
  const t = label.toLowerCase()
  if (/\b(late night|midnight)\b/.test(t)) return 'late night'
  if (/\bnight\b/.test(t)) return 'night'
  if (/\b(evening|dusk|sunset|twilight)\b/.test(t)) return 'evening'
  if (/\b(dawn|sunrise)\b/.test(t)) return 'dawn'
  if (/\b(afternoon)\b/.test(t)) return 'afternoon'
  if (/\b(noon|midday)\b/.test(t)) return 'midday'
  if (/\b(morning|day|daytime)\b/.test(t)) return 'morning'
  return null
}

/** Times of day that look alike, for picking a background when there is no exact one. */
export function nightLike(t: TimeOfDay): boolean {
  return t === 'night' || t === 'late night'
}
