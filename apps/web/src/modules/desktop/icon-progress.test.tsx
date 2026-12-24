import type { ImportSession, JobOut } from '@semestra/api-client'
import { waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterEach, expect, test } from 'vitest'
import { API, renderWithRouter, server } from '@/test-utils'
import { IconProgress } from './IconProgress'
import { installApp, removeApp } from './test-app'

afterEach(removeApp)

const job = (id: string, change: Partial<JobOut>) =>
  ({ id, status: 'running', ...change }) as JobOut

test("the app's icon shows how far imports and jobs are, until there are none", async () => {
  const { bridge } = installApp()
  let items = [job('download', { progress: 40 }), job('queued', { status: 'pending', progress: 0 })]
  const reading = {
    id: 's1',
    status: 'extracting',
    job_id: 'read',
    source_refs: [],
    summary: {},
  } as unknown as ImportSession
  server.use(
    http.get(`${API}/jobs`, () => HttpResponse.json({ items, next_cursor: null })),
    http.get(`${API}/jobs/read`, () => HttpResponse.json(job('read', { progress: 80 }))),
    http.get(`${API}/programs/p1/imports`, () =>
      HttpResponse.json({ items: [reading], next_cursor: null }),
    ),
  )
  const { queryClient } = renderWithRouter(<IconProgress programId="p1" />)
  await waitFor(() => expect(bridge.setProgress).toHaveBeenLastCalledWith(0.6))

  items = []
  reading.status = 'ready'
  void queryClient.invalidateQueries()
  await waitFor(() => expect(bridge.setProgress).toHaveBeenLastCalledWith(null))
})
