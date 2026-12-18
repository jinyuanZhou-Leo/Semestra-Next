import { describe, expect, it } from 'vitest'
import {
  cleanBreadcrumb,
  cleanEvent,
  cleanSpan,
  cleanUrl,
  routePattern,
  tracesSampleRate,
} from './sentry-scrub'

const ID = '0198f3c2-7b1e-7a55-9c0d-3e1f6a2b4c5d'

describe('cleanUrl', () => {
  it('drops the query string, fragment and credentials and replaces ids and typed values', () => {
    expect(cleanUrl(`https://u:p@api.example.com/programs/${ID}/calendar-feed?token=s#x`)).toBe(
      'https://api.example.com/programs/:id/calendar-feed',
    )
    expect(cleanUrl('/programs/p1/subject-colors/CSC108?x=1')).toBe(
      '/programs/:id/subject-colors/:id',
    )
  })

  it('keeps route patterns', () => {
    expect(cleanUrl('/p/$programId/assistant/{-$sessionId}')).toBe(
      '/p/$programId/assistant/{-$sessionId}',
    )
  })
})

describe('routePattern', () => {
  it('is the URL pattern of a route id, without layouts and pathless markers', () => {
    expect(routePattern('/_authed/p/$programId/c/$courseId/$page')).toBe(
      '/p/$programId/c/$courseId/$page',
    )
    expect(routePattern('/login_/reset')).toBe('/login/reset')
  })
})

describe('cleanSpan', () => {
  it('names a page span by its route pattern and keeps no ids, queries or element text', () => {
    const span = cleanSpan({
      name: '/_authed/p/$programId/$page',
      attributes: {
        'url.template': '/_authed/p/$programId/$page',
        'url.path': `/p/${ID}/grades`,
        'url.full': `https://app.example.com/p/${ID}/grades?name=Ann#top`,
        'url.path.parameter.programId': ID,
        'params.programId': ID,
        'browser.web_vital.lcp.element': 'div > h1[title="Ann\'s thesis"]',
        'cls.source.1': 'button[aria-label="Delete Ann"]',
        'sentry.op': 'navigation',
      },
    })
    expect(span.name).toBe('/p/$programId/$page')
    expect(span.attributes).toEqual({
      'url.template': '/p/$programId/$page',
      'url.path': '/p/:id/grades',
      'url.full': 'https://app.example.com/p/:id/grades',
      'sentry.op': 'navigation',
    })
  })

  it('cleans the URL in a request span name and typed attribute values', () => {
    const span = cleanSpan({
      name: `GET /courses/${ID}/files`,
      attributes: { 'http.url': { value: `/files?q=x`, type: 'string' } },
    })
    expect(span.name).toBe('GET /courses/:id/files')
    expect(span.attributes).toEqual({ 'http.url': { value: '/files', type: 'string' } })
  })
})

describe('cleanEvent', () => {
  it('leaves no user, query string or clicked text', () => {
    const event = cleanEvent({
      user: { id: '1' },
      transaction: '/_authed/p/$programId/',
      request: { url: `https://app.example.com/p/${ID}?x=1` },
      breadcrumbs: [
        { category: 'ui.click', message: 'button.delete[aria-label="Ann"]' },
        { category: 'console', message: 'Ann' },
        { category: 'navigation', data: { from: `/p/${ID}?a=1`, to: '/login?redirect=%2Fp' } },
      ],
    })
    expect(event.user).toBeUndefined()
    expect(event.transaction).toBe('/p/$programId/')
    expect(event.request).toEqual({ url: 'https://app.example.com/p/:id' })
    expect(event.breadcrumbs).toEqual([
      { category: 'navigation', data: { from: '/p/:id', to: '/login' } },
    ])
  })

  it('drops breadcrumbs of what the user did', () => {
    expect(cleanBreadcrumb({ category: 'ui.input' })).toBeNull()
  })
})

describe('tracesSampleRate', () => {
  it('uses the configured share, else 1 in development and 0.1 in production', () => {
    expect(tracesSampleRate('0.5', false)).toBe(0.5)
    expect(tracesSampleRate('0', false)).toBe(0)
    expect(tracesSampleRate(undefined, true)).toBe(1)
    expect(tracesSampleRate('', false)).toBe(0.1)
    expect(tracesSampleRate('7', false)).toBe(0.1)
    expect(tracesSampleRate('lots', true)).toBe(1)
  })
})
