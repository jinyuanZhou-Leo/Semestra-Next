import { academicsCourseGet, academicsProgramCreate } from '@semestra/api-client'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { API, server } from '@/test-utils'
import '@/app/api'

beforeAll(() => server.listen())
afterEach(() => server.resetHandlers())

describe('request headers', () => {
  it('sends reads without custom headers, so the hosted app needs no CORS preflight', async () => {
    let custom: string[] = []
    server.use(
      http.get(`${API}/courses/c1`, ({ request }) => {
        // the app's own headers are all `x-*`; the rest is added by the runtime
        custom = [...request.headers.keys()].filter((name) => name.startsWith('x-'))
        return HttpResponse.json({})
      }),
    )
    await academicsCourseGet({ path: { course_id: 'c1' } })
    expect(custom).toEqual([])
  })

  it('names each request that changes data, for the events it causes', async () => {
    const ids: (string | null)[] = []
    server.use(
      http.post(`${API}/programs`, ({ request }) => {
        ids.push(request.headers.get('X-Request-ID'))
        return HttpResponse.json({})
      }),
    )
    await academicsProgramCreate({ body: { name: 'A' } as never })
    await academicsProgramCreate({ body: { name: 'B' } as never })
    expect(ids[0]).toBeTruthy()
    expect(ids[1]).toBeTruthy()
    expect(ids[0]).not.toBe(ids[1])
  })
})
