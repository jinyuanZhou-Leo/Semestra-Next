import type { Course } from '@semestra/api-client'
import { expect, test } from 'vitest'
import { readDates } from './dates'
import { readTitle, stripTokens } from './parse'

// A Thursday.
const NOW = new Date('2026-11-12T10:00:00')
const course = (id: string, code: string) => ({ id, code }) as Course
const COURSES = [course('c1', 'APS105H1'), course('m1', 'MAT135H1'), course('m5', 'MAT135H5')]

function read(text: string, locale = 'en') {
  const tokens = readTitle(text, {
    courses: COURSES,
    readDates: (t) => readDates(t, NOW, locale),
  })
  return { title: stripTokens(text, tokens), tokens }
}

test('reads an English date and time, a priority mark and a course code', () => {
  const { title, tokens } = read('Fri 5pm aps 105 lab report !!!')
  expect(title).toBe('lab report')
  expect(tokens).toMatchObject([
    { kind: 'date', text: 'Fri 5pm', due_date: '2026-11-13', due_time: '17:00' },
    { kind: 'course', text: 'aps 105', course_id: 'c1' },
    { kind: 'priority', text: '!!!', priority: 'high' },
  ])
})

test('reads Chinese, and takes the words out without leaving spaces between Chinese', () => {
  const { title, tokens } = read('明天下午3点交APS105H1作业 ！！', 'zh-CN')
  expect(title).toBe('交作业')
  expect(tokens).toMatchObject([
    { kind: 'date', due_date: '2026-11-13', due_time: '15:00' },
    { kind: 'course', course_id: 'c1' },
    { kind: 'priority', priority: 'medium' },
  ])
})

test('a date that runs into a course code stops before it', () => {
  expect(read('明天下午3点 APS105 作业', 'zh-CN')).toMatchObject({
    title: '作业',
    tokens: [{ kind: 'date', text: '明天下午3点', due_time: '15:00' }, { kind: 'course' }],
  })
})

test('a bare hour or month is not a date', () => {
  for (const text of ['学一点线代', '准备两点讲演', 'Email prof at 3', '3月计划']) {
    expect(read(text, /[a-z]/i.test(text) ? 'en' : 'zh-CN').tokens).toEqual([])
  }
  expect(read('周五 tonight 复习', 'zh-CN').tokens).toMatchObject([{ kind: 'date' }])
})

test('two or three marks right after Chinese set the priority; one is punctuation', () => {
  expect(read('交作业！！', 'zh-CN')).toMatchObject({
    title: '交作业',
    tokens: [{ kind: 'priority', priority: 'medium' }],
  })
  expect(read('太好了！', 'zh-CN').tokens).toEqual([])
})

test('a date without a time leaves the time empty', () => {
  expect(read('Read chapter 3 next Monday').tokens).toMatchObject([
    { kind: 'date', due_date: '2026-11-16', due_time: null },
  ])
})

test('a code that starts two courses names neither', () => {
  expect(read('MAT135 problem set').tokens).toEqual([])
  expect(read('MAT135H5 problem set').tokens).toMatchObject([{ course_id: 'm5' }])
})

test('a title with nothing else in it stays as typed', () => {
  expect(read('tomorrow').tokens).toEqual([])
  expect(read('Hello! world').tokens).toEqual([])
  expect(read('Read chapter 3').tokens).toEqual([])
})

test('reads "every …" as a repeat, in Chinese and English, and only then', () => {
  expect(read('每周五 读第 3 章', 'zh-CN')).toMatchObject({
    title: '读第 3 章',
    tokens: [{ kind: 'repeat', text: '每周五', repeat: { frequency: 'weekly', weekdays: ['fr'] } }],
  })
  expect(read('每两周交周报', 'zh-CN').tokens).toMatchObject([
    { kind: 'repeat', repeat: { frequency: 'weekly', interval: 2, weekdays: [] } },
  ])
  expect(read('problem set every Mon and Wed').tokens).toMatchObject([
    { kind: 'repeat', repeat: { frequency: 'weekly', weekdays: ['mo', 'we'] } },
  ])
  expect(read('quiz every 2 weeks Fri 5pm')).toMatchObject({
    title: 'quiz',
    tokens: [
      { kind: 'repeat', repeat: { interval: 2 } },
      { kind: 'date', due_date: '2026-11-13', due_time: '17:00' },
    ],
  })
  expect(read('Weekly reading').tokens).toEqual([])
  // No repeat every 0 days: the API takes 1 to 99.
  for (const [text, locale] of [['every 0 days drink water'], ['每 0 天 喝水', 'zh-CN']] as const) {
    expect(read(text, locale).tokens.some((t) => t.kind === 'repeat')).toBe(false)
  }
})

test('reads a time written with the repeat ("every Fri 5pm")', () => {
  expect(read('lab every Fri 5pm')).toMatchObject({
    title: 'lab',
    tokens: [
      { kind: 'repeat', text: 'every Fri', repeat: { weekdays: ['fr'] } },
      { kind: 'date', text: '5pm', due_date: '2026-11-13', due_time: '17:00' },
    ],
  })
  expect(read('每周五下午5点 交实验', 'zh-CN')).toMatchObject({
    title: '交实验',
    tokens: [
      { kind: 'repeat', text: '每周五', repeat: { weekdays: ['fr'] } },
      { kind: 'date', text: '下午5点', due_date: '2026-11-13', due_time: '17:00' },
    ],
  })
})
