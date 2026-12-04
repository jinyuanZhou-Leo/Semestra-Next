/**
 * The Gregorian dates of the Chinese lunisolar calendar's festivals, worked out from the positions
 * of the sun and moon instead of a table, so they never run out. The rules are the ones the
 * calendar is defined by (GB/T 33661-2017): a month starts on the day of the new moon in Beijing
 * time (UTC+8); the month holding the winter solstice is the 11th; in a year (solstice to solstice)
 * with 13 months, the first month holding no major solar term (中气) is a leap month.
 *
 * New moons follow Meeus, Astronomical Algorithms ch. 49 (within a minute or so of the true time)
 * and the sun's longitude ch. 25 (about 0.01°, a quarter of an hour). The Spring and Mid-Autumn
 * festivals of every year 1929–2200 match the official tables (`lunar.test.ts` keeps 2000–2100);
 * before 1929 China kept Beijing's local mean time, not UTC+8, so a few earlier dates differ.
 */

const RAD = Math.PI / 180
const DAY_MS = 86_400_000
/** Julian day of the Unix epoch. */
const UNIX_JD = 2_440_587.5
const BEIJING_MS = 8 * 3_600_000

/** ΔT = TT − UT in seconds (Espenak & Meeus polynomials). */
function deltaT(year: number): number {
  const t = year - 2000
  if (year < 2005) return 63.86 + 0.3345 * t - 0.060374 * t * t
  if (year < 2050) return 62.92 + 0.32217 * t + 0.005589 * t * t
  const u = (year - 1820) / 100
  return -20 + 32 * u * u - 0.5628 * (2150 - year)
}

const yearOf = (jd: number) => 2000 + (jd - 2_451_545) / 365.25

/** The day (days since 1970-01-01) in Beijing time of an instant given as a Julian Ephemeris Day. */
function beijingDay(jde: number): number {
  const jdUt = jde - deltaT(yearOf(jde)) / 86_400
  return Math.floor(((jdUt - UNIX_JD) * DAY_MS + BEIJING_MS) / DAY_MS)
}

/** Midnight at the start of a Beijing day, as a Julian Ephemeris Day. */
function beijingMidnight(day: number): number {
  const jdUt = (day * DAY_MS - BEIJING_MS) / DAY_MS + UNIX_JD
  return jdUt + deltaT(yearOf(jdUt)) / 86_400
}

// prettier-ignore
const PERIODIC: readonly (readonly [number, number, number, number, number])[] = [
  // [coefficient, E power, M, M′, F] for the sum of sines in Meeus 49.
  [-0.4072, 0, 0, 1, 0], [0.17241, 1, 1, 0, 0], [0.01608, 0, 0, 2, 0], [0.01039, 0, 0, 0, 2],
  [0.00739, 1, -1, 1, 0], [-0.00514, 1, 1, 1, 0], [0.00208, 2, 2, 0, 0], [-0.00111, 0, 0, 1, -2],
  [-0.00057, 0, 0, 1, 2], [0.00056, 1, 1, 2, 0], [-0.00042, 0, 0, 3, 0], [0.00042, 1, 1, 0, 2],
  [0.00038, 1, 1, 0, -2], [-0.00024, 1, -1, 2, 0], [-0.00007, 0, 2, 1, 0], [0.00004, 0, 0, 2, -2],
  [0.00004, 0, 3, 0, 0], [0.00003, 0, 1, 1, -2], [0.00003, 0, 0, 2, 2], [-0.00003, 0, 1, 1, 2],
  [0.00003, 0, -1, 1, 2], [-0.00002, 0, -1, 1, -2], [-0.00002, 0, 1, 3, 0], [0.00002, 0, 0, 4, 0],
]

/** The instant of new moon number `k` (k = 0 is 2000-01-06), as a Julian Ephemeris Day. */
function newMoon(k: number): number {
  const t = k / 1236.85
  const t2 = t * t
  const t3 = t2 * t
  let jde =
    2_451_550.09766 + 29.530588861 * k + 0.00015437 * t2 - 0.00000015 * t3 + 7.3e-10 * t2 * t2
  const e = 1 - 0.002516 * t - 0.0000074 * t2
  const m = (2.5534 + 29.1053567 * k - 0.0000014 * t2 - 0.00000011 * t3) * RAD
  const mp =
    (201.5643 + 385.81693528 * k + 0.0107582 * t2 + 0.00001238 * t3 - 5.8e-8 * t2 * t2) * RAD
  const f =
    (160.7108 + 390.67050284 * k - 0.0016118 * t2 - 0.00000227 * t3 + 1.1e-8 * t2 * t2) * RAD
  const omega = (124.7746 - 1.5637558 * k + 0.0020672 * t2 + 0.00000215 * t3) * RAD
  for (const [c, ePower, cm, cmp, cf] of PERIODIC) {
    jde += c * e ** ePower * Math.sin(cm * m + cmp * mp + cf * f)
  }
  jde -= 0.00017 * Math.sin(omega)
  // prettier-ignore
  const planetary: readonly (readonly [number, number, number])[] = [
    [325, 299.77, 0.107408], [165, 251.88, 0.016321], [164, 251.83, 26.651886],
    [126, 349.42, 36.412478], [110, 84.66, 18.206239], [62, 141.74, 53.303771],
    [60, 207.14, 2.453732], [56, 154.84, 7.30686], [47, 34.52, 27.261239],
    [42, 207.19, 0.121824], [40, 291.34, 1.844379], [37, 161.72, 24.198154],
    [35, 239.56, 25.513099], [23, 331.55, 3.592518],
  ]
  for (const [c, a, b] of planetary) {
    const angle = a + b * k - (c === 325 ? 0.009173 * t2 : 0)
    jde += c * 1e-6 * Math.sin(angle * RAD)
  }
  return jde
}

/** The sun's apparent longitude in degrees at a Julian Ephemeris Day. */
function sunLongitude(jde: number): number {
  const t = (jde - 2_451_545) / 36_525
  const l0 = 280.46646 + 36_000.76983 * t + 0.0003032 * t * t
  const m = (357.52911 + 35_999.05029 * t - 0.0001537 * t * t) * RAD
  const c =
    (1.914602 - 0.004817 * t - 0.000014 * t * t) * Math.sin(m) +
    (0.019993 - 0.000101 * t) * Math.sin(2 * m) +
    0.000289 * Math.sin(3 * m)
  const omega = (125.04 - 1934.136 * t) * RAD
  const longitude = l0 + c - 0.00569 - 0.00478 * Math.sin(omega)
  return ((longitude % 360) + 360) % 360
}

/** The Beijing day of the winter solstice in December of `year`. */
function winterSolstice(year: number): number {
  let jde = 2_451_545 + (year - 2000) * 365.2422 + 354
  for (let i = 0; i < 20; i++) {
    const behind = ((270 - sunLongitude(jde) + 540) % 360) - 180
    jde += (behind * 365.2422) / 360
    if (Math.abs(behind) < 1e-6) break
  }
  return beijingDay(jde)
}

/** The number of the last new moon that falls on or before a Beijing day. */
function newMoonOnOrBefore(day: number): number {
  let k = Math.ceil((beijingMidnight(day) - 2_451_550.09766) / 29.530588861) + 1
  while (beijingDay(newMoon(k)) > day) k--
  return k
}

type LunarMonth = { start: number; month: number; leap: boolean }

/** The months from the 11th month of `year - 1` up to (not including) the 11th month of `year`. */
function monthsOf(year: number): LunarMonth[] {
  const first = newMoonOnOrBefore(winterSolstice(year - 1))
  const next = newMoonOnOrBefore(winterSolstice(year))
  const starts: number[] = []
  for (let k = first; k <= next; k++) starts.push(beijingDay(newMoon(k)))
  const count = next - first
  // A major solar term falls in a month when the sun crosses a multiple of 30° during it.
  const holdsMajorTerm = (i: number) =>
    Math.floor(sunLongitude(beijingMidnight(starts[i + 1]!)) / 30) !==
    Math.floor(sunLongitude(beijingMidnight(starts[i]!)) / 30)
  const months: LunarMonth[] = [{ start: starts[0]!, month: 11, leap: false }]
  let leapPlaced = count !== 13
  for (let i = 1; i < count; i++) {
    const previous = months[i - 1]!.month
    if (!leapPlaced && !holdsMajorTerm(i)) {
      months.push({ start: starts[i]!, month: previous, leap: true })
      leapPlaced = true
    } else {
      months.push({ start: starts[i]!, month: previous === 12 ? 1 : previous + 1, leap: false })
    }
  }
  return months
}

const cache = new Map<number, LunarMonth[]>()

const iso = (day: number) => new Date(day * DAY_MS).toISOString().slice(0, 10)

/**
 * The Gregorian date (`YYYY-MM-DD`) of day `day` of lunar month `month` (not a leap month) in the
 * lunar year that starts in Gregorian `year`. Months 1–10 only (11 and 12 belong to the year
 * before in this list).
 */
export function lunarToGregorian(year: number, month: number, day: number): string {
  let months = cache.get(year)
  if (!months) {
    months = monthsOf(year)
    cache.set(year, months)
  }
  const found = months.find((m) => m.month === month && !m.leap)
  if (!found) throw new Error(`No lunar month ${month} in ${year}`)
  return iso(found.start + day - 1)
}
