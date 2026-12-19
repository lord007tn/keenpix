import { DelayedError } from '@keenpix/bullmq'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPrewarmProcessor } from './process-prewarm'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('createPrewarmProcessor', () => {
  const processPrewarm = createPrewarmProcessor({
    transformUrl: 'http://transform:3002',
    secret: 'worker-secret',
    timeoutMs: 60_000,
  })
  const data = {
    accept: 'image/avif,image/webp,image/*',
    correlationId: 'correlation-1',
    params: { fmt: 'auto', project: 'project_1', w: '640' },
    projectId: 'project_1',
    requestedAt: '2026-08-13T00:00:00.000Z',
    src: 'https://images.example.com/photo.jpg',
    version: 1 as const,
  }

  it('sends an authenticated job to the transform runtime', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 204 }))
    vi.stubGlobal('fetch', fetchMock)
    await processPrewarm(
      { data, attemptsStarted: 1, moveToDelayed: vi.fn() },
      'lock',
    )

    expect(fetchMock).toHaveBeenCalledOnce()
    expect(fetchMock.mock.calls[0][0].toString()).toBe(
      'http://transform:3002/v1/transforms/prewarm',
    )
    expect(fetchMock.mock.calls[0][1]).toMatchObject({
      body: JSON.stringify(data),
      headers: {
        authorization: 'Bearer worker-secret',
        'content-type': 'application/json',
        'x-correlation-id': 'correlation-1',
      },
      method: 'POST',
    })
  })

  it.each([
    [1, '1', 1],
    [2, '7', 7],
    [4, '1', 8],
    [5, '1', 16],
    [8, '1', 128],
  ] as const)('defers a busy transform on start %i', async (attemptsStarted, retry, delay) => {
    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_000_000)
    const moveToDelayed = vi.fn()
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response('Busy', {
          status: 503,
          headers: { 'retry-after': retry },
        }),
      ),
    )
    await expect(
      processPrewarm({ data, attemptsStarted, moveToDelayed }, 'lock'),
    ).rejects.toBeInstanceOf(DelayedError)
    expect(moveToDelayed).toHaveBeenCalledExactlyOnceWith(
      1_700_000_000_000 + delay * 1000,
      'lock',
    )
  })

  it.each([
    [503, '', 1],
    [503, '1', 9],
    [503, '-1', 1],
    [503, '99999', 1],
    [500, '1', 1],
  ] as const)('keeps ordinary retries for HTTP %i with Retry-After "%s" on start %i', async (status, retry, attemptsStarted) => {
    const moveToDelayed = vi.fn()
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response('sensitive body', {
          status,
          headers: { 'retry-after': retry },
        }),
      ),
    )
    await expect(
      processPrewarm({ data, attemptsStarted, moveToDelayed }, 'lock'),
    ).rejects.toEqual(new Error(`Prewarm transform failed with HTTP ${status}`))
    expect(moveToDelayed).not.toHaveBeenCalled()
  })
})
