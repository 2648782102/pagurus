// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createOrganizationSource } from '../src/client/organization.ts'

/**
 * One poller serves every organization surface. What matters is that it starts
 * on the first reader, stops on the last, and never blanks the board because one
 * request failed.
 */

const session = {
  bossSession: { id: 'boss_1', state: 'active' },
  projects: [{ id: 'project_alpha', state: 'active' }],
}

function stubFetch(impl: () => Promise<Response>) {
  const fetchMock = vi.fn(impl)
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

describe('organization source', () => {
  beforeEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('starts polling on the first reader and stops on the last', async () => {
    vi.useFakeTimers()
    const fetchMock = stubFetch(async () => new Response(JSON.stringify(session), { status: 200 }))
    const source = createOrganizationSource()

    // Nothing is polled before a surface reads.
    expect(fetchMock).not.toHaveBeenCalled()

    const first = source.retain()
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(source.snapshot.getSnapshot().status).toBe('ready')
    expect(source.snapshot.getSnapshot().session).toEqual(session)

    // A second reader shares the same poll rather than adding one.
    const second = source.retain()
    await vi.advanceTimersByTimeAsync(4_000)
    expect(fetchMock).toHaveBeenCalledTimes(2)

    second()
    await vi.advanceTimersByTimeAsync(4_000)
    expect(fetchMock).toHaveBeenCalledTimes(3)

    first()
    await vi.advanceTimersByTimeAsync(12_000)
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('keeps the last good document when a read fails', async () => {
    vi.useFakeTimers()
    let failing = false
    stubFetch(async () => failing
      ? new Response('nope', { status: 503 })
      : new Response(JSON.stringify(session), { status: 200 }))
    const source = createOrganizationSource()
    const release = source.retain()
    await vi.advanceTimersByTimeAsync(0)
    expect(source.snapshot.getSnapshot().status).toBe('ready')

    failing = true
    await vi.advanceTimersByTimeAsync(4_000)
    const failed = source.snapshot.getSnapshot()
    // The status reports the failure; the organization stays on screen.
    expect(failed.status).toBe('error')
    expect(failed.session).toEqual(session)
    expect(failed.error).toContain('503')
    release()
  })

  it('releases an idempotent handle without double-decrementing', async () => {
    vi.useFakeTimers()
    const fetchMock = stubFetch(async () => new Response(JSON.stringify(session), { status: 200 }))
    const source = createOrganizationSource()
    const release = source.retain()
    const second = source.retain()
    release()
    release()
    second()
    await vi.advanceTimersByTimeAsync(8_000)
    // One start read; no further tick once every handle is released.
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
