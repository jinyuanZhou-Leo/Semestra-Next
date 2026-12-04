export type HolidayId =
  | 'new_year'
  | 'spring_eve'
  | 'spring'
  | 'lantern'
  | 'valentine'
  | 'mid_autumn'
  | 'thanksgiving'
  | 'halloween'
  | 'christmas_eve'
  | 'christmas'
  | 'new_year_eve'
  | 'term_start'
  | 'term_end'

/** Sample-only labels (the real ones go through Paraglide). */
export const SAMPLE_TEXT: Record<
  HolidayId,
  { name: string; greeting: string; tone: string; date: string }
> = {
  new_year: { name: '元旦', greeting: '新年快乐', tone: 'var(--subject-8)', date: '2027年1月1日星期五' },
  new_year_eve: { name: '跨年夜', greeting: '明年见', tone: 'var(--subject-8)', date: '2026年12月31日星期四' },
  spring_eve: { name: '除夕', greeting: '除夕快乐', tone: 'var(--subject-1)', date: '2027年2月5日星期五' },
  spring: { name: '春节', greeting: '新春快乐', tone: 'var(--subject-1)', date: '2027年2月6日星期六' },
  lantern: { name: '元宵节', greeting: '元宵快乐', tone: 'var(--subject-1)', date: '2027年2月20日星期六' },
  valentine: { name: '情人节', greeting: '情人节快乐', tone: 'var(--subject-10)', date: '2027年2月14日星期日' },
  mid_autumn: { name: '中秋节', greeting: '中秋快乐', tone: 'var(--subject-2)', date: '2027年9月15日星期三' },
  thanksgiving: { name: '感恩节', greeting: '感恩节快乐', tone: 'var(--subject-2)', date: '2027年10月11日星期一' },
  halloween: { name: '万圣节', greeting: '万圣节快乐', tone: 'var(--subject-2)', date: '2027年10月31日星期日' },
  christmas_eve: { name: '平安夜', greeting: '平安夜快乐', tone: 'var(--subject-5)', date: '2026年12月24日星期四' },
  christmas: { name: '圣诞节', greeting: '圣诞快乐', tone: 'var(--subject-5)', date: '2026年12月25日星期五' },
  term_start: { name: '开学第一天', greeting: '新学期加油', tone: 'var(--primary)', date: '2027年1月4日星期一' },
  term_end: { name: '学期最后一天', greeting: '这学期辛苦了', tone: 'var(--primary)', date: '2026年12月18日星期五' },
}

/** Samples: `?egg=<id>` pretends today is that holiday. */
export function sampleHoliday(): HolidayId | null {
  const id = new URLSearchParams(location.search).get('egg')
  return id && id in SAMPLE_TEXT ? (id as HolidayId) : null
}

/** Samples: `?c=a|b|c` picks the concept. */
export function sampleConcept(): string {
  return new URLSearchParams(location.search).get('c') ?? ''
}
export const SCENE = true
