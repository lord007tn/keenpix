import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createTransformApp } from './app'
import { getTransformCapacity, handleTransformRequest } from './transform'

const mocks = vi.hoisted(() => ({
  fetchOrigin: vi.fn(),
  read: vi.fn(),
  render: vi.fn(),
  write: vi.fn(),
}))

vi.mock('@keenpix/transform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@keenpix/transform')>()),
  assertSafeOrigin: vi.fn(),
  fetchOriginImage: mocks.fetchOrigin,
  transformImage: mocks.render,
}))
vi.mock('@keenpix/cache', () => ({
  createTransformCache: () => ({
    buildKey: (input: { url: string }) => input.url,
    cacheControl: 'public',
    probe: async () => true,
    read: mocks.read,
    write: mocks.write,
  }),
}))
vi.mock('@keenpix/analytics', () => ({
  createRequestEventBuffer: () => ({ enqueue: vi.fn(), flush: vi.fn() }),
}))
vi.mock('@keenpix/database/image-measurement', () => ({
  createImageMeasurementBuffer: () => ({
    enqueue: vi.fn(),
    shutdown: vi.fn(),
  }),
}))
vi.mock('@keenpix/logger', () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() }),
  runWithLogContext: (_context: unknown, run: () => unknown) => run(),
}))
vi.mock('@keenpix/database', () => ({ prisma: { $queryRaw: async () => [] } }))
vi.mock('@keenpix/clickhouse', () => ({ pingClickhouse: vi.fn() }))
vi.mock('./data-access', () => ({
  getTransformProject: async () => ({
    allowedOrigins: ['example.test'],
    autoFormat: true,
    defaultDpr: 1,
    defaultFit: 'cover',
    defaultQuality: 75,
    id: 'project',
    orgId: 'organization',
  }),
  orgCanServe: async () => true,
}))
vi.mock('./env', () => ({
  env: {
    KEENPIX_MODE: 'cloud',
    KEENPIX_APP_URL: 'https://keenpix.example',
    KEENPIX_WORKER_SECRET: 'test-worker',
  },
}))

function requestImage(name: string) {
  return handleTransformRequest(
    new Request('https://transform.example.test/img/source?project=project'),
    `https://example.test/${name}.jpg`,
  )
}

function prewarmImage(name: string) {
  const response = createTransformApp().request('/v1/transforms/prewarm', {
    method: 'POST',
    headers: {
      authorization: 'Bearer test-worker',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      version: 1,
      projectId: 'project',
      src: `https://example.test/${name}.jpg`,
      correlationId: 'test-request',
      params: {},
      accept: 'image/webp',
      requestedAt: '2026-12-19T00:00:00Z',
    }),
  })
  // Hono may answer synchronously; the tests collect these as promises.
  return Promise.resolve(response)
}

// Holds each cache write, keyed by source URL, until the test releases it.
function holdCacheWrites() {
  const held = new Map<string, () => void>()
  mocks.write.mockImplementation(
    (key: string) =>
      new Promise<void>((resolve) => {
        held.set(key, resolve)
      }),
  )
  return {
    release(name: string) {
      held.get(`https://example.test/${name}.jpg`)?.()
    },
    releaseAll() {
      mocks.write.mockResolvedValue(undefined)
      for (const resolve of held.values()) {
        resolve()
      }
    },
  }
}

describe('image transform concurrency', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.fetchOrigin.mockResolvedValue(Buffer.from('origin'))
    mocks.render.mockResolvedValue({ data: Buffer.from('rendered') })
    mocks.read.mockResolvedValue(null)
    mocks.write.mockResolvedValue(undefined)
  })

  it('absorbs bursts, coalesces waiting requests and rejects excess without fetching', async () => {
    const before = getTransformCapacity().totals
    let release: () => void = () => undefined
    const blocked = new Promise<void>((resolve) => {
      release = resolve
    })
    mocks.write.mockReturnValue(blocked)
    const requests = Array.from({ length: 72 }, (_, i) =>
      requestImage(String(i)),
    )
    try {
      // Four completed outputs can keep writing while their next waiters run.
      await vi.waitFor(() => expect(mocks.write).toHaveBeenCalledTimes(12))
      requests.push(...['72', '73', '74', '75'].map(requestImage))
      const duplicate = requestImage('71')
      const writing = requestImage('0')
      const full = await requestImage('overflow')
      expect(full.status).toBe(503)
      expect(full.headers.get('cache-control')).toBe('no-store')
      expect(full.headers.get('retry-after')).toBe('1')
      const prewarm = await prewarmImage('background')
      expect(prewarm.status).toBe(503)
      expect(prewarm.headers.get('retry-after')).toBe('1')
      expect(mocks.fetchOrigin).toHaveBeenCalledTimes(12)
      const health = await createTransformApp().request('/health')
      expect(health.status).toBe(200)
      expect(await health.json()).toMatchObject({
        capacity: {
          active: 8,
          activeBackground: 0,
          waiting: 64,
          overlappingWrites: 4,
          maxActive: 8,
          maxWaiting: 64,
          maxWaitMs: 2500,
          totals: {
            queued: before.queued + 68,
            rejected: before.rejected + 1,
            expired: before.expired,
            prewarmDeferred: before.prewarmDeferred + 1,
          },
        },
      })
      release()
      const responses = await Promise.all([...requests, duplicate, writing])
      expect(responses.every((response) => response.status === 200)).toBe(true)
      expect(mocks.fetchOrigin).toHaveBeenCalledTimes(76)
      expect(getTransformCapacity()).toMatchObject({
        active: 0,
        waiting: 0,
        overlappingWrites: 0,
      })
    } finally {
      release()
      await Promise.all(requests)
    }
  })

  it('skips an expired waiter during handoff even if its timer has not run', async () => {
    const writes = holdCacheWrites()
    const now = vi.spyOn(performance, 'now').mockReturnValue(0)
    const before = getTransformCapacity().totals
    const requests = Array.from({ length: 8 }, (_, i) =>
      requestImage(String(i)),
    )
    try {
      await vi.waitFor(() => expect(mocks.write).toHaveBeenCalledTimes(8))
      requests.push(requestImage('expired'))
      await vi.waitFor(() => expect(getTransformCapacity().waiting).toBe(1))
      now.mockReturnValue(1000)
      requests.push(requestImage('next'))
      await vi.waitFor(() => expect(getTransformCapacity().waiting).toBe(2))
      now.mockReturnValue(2500)
      writes.release('0')
      expect((await requests[8]).status).toBe(503)
      await vi.waitFor(() => expect(mocks.write).toHaveBeenCalledTimes(9))
      expect(mocks.write.mock.calls[8][0]).toBe('https://example.test/next.jpg')
      expect(getTransformCapacity()).toMatchObject({
        active: 8,
        waiting: 0,
        totals: { expired: before.expired + 1, rejected: before.rejected },
      })
    } finally {
      now.mockRestore()
      writes.releaseAll()
      await Promise.all(requests)
    }
    expect(getTransformCapacity().active).toBe(0)
  })

  it('keeps oversized outputs in their original slots until storage settles', async () => {
    const writes = holdCacheWrites()
    mocks.render.mockResolvedValue({ data: Buffer.alloc(1024 * 1024 + 1) })
    const requests = Array.from({ length: 9 }, (_, i) =>
      requestImage(String(i)),
    )
    try {
      await vi.waitFor(() => expect(mocks.write).toHaveBeenCalledTimes(8))
      expect(mocks.fetchOrigin).toHaveBeenCalledTimes(8)
      writes.release('0')
      await vi.waitFor(() => expect(mocks.write).toHaveBeenCalledTimes(9))
    } finally {
      writes.releaseAll()
      await Promise.all(requests)
    }
  })

  it('does not release a handed-off render slot twice when storage fails', async () => {
    const writes = holdCacheWrites()
    mocks.write.mockRejectedValueOnce(new Error('storage offline'))
    const requests = Array.from({ length: 14 }, (_, i) =>
      requestImage(String(i)),
    )
    try {
      expect(await (await requests[0]).text()).toBe('rendered')
      // One failed write, four overlapping writes and eight occupied slots.
      await vi.waitFor(() => expect(mocks.write).toHaveBeenCalledTimes(13))
      expect(mocks.fetchOrigin).toHaveBeenCalledTimes(13)
      writes.release('7')
      await vi.waitFor(() => expect(mocks.write).toHaveBeenCalledTimes(14))
    } finally {
      writes.releaseAll()
      await Promise.all(requests)
    }
  })

  it('hands a failed slot to the oldest waiter without admitting another download', async () => {
    let failFirst: (error: Error) => void = () => undefined
    let release: () => void = () => undefined
    const first = new Promise<Buffer>((_, reject) => {
      failFirst = reject
    })
    const rest = new Promise<Buffer>((resolve) => {
      release = () => resolve(Buffer.from('source'))
    })
    mocks.fetchOrigin.mockReturnValueOnce(first).mockReturnValue(rest)
    const requests = Array.from({ length: 10 }, (_, i) =>
      requestImage(String(i)),
    )
    try {
      await vi.waitFor(() => expect(mocks.fetchOrigin).toHaveBeenCalledTimes(8))
      failFirst(new Error('origin unavailable'))
      expect((await requests[0]).status).toBe(500)
      await vi.waitFor(() => expect(mocks.fetchOrigin).toHaveBeenCalledTimes(9))
      release()
      const responses = await Promise.all(requests.slice(1))
      expect(responses.every((response) => response.ok)).toBe(true)
      expect(mocks.write.mock.calls.map(([key]) => key)).toEqual(
        requests.slice(1).map((_, i) => `https://example.test/${i + 1}.jpg`),
      )
    } finally {
      release()
      await Promise.all(requests)
    }
  })

  it('expires waiting misses while still serving a cache hit and a duplicate', async () => {
    let resolveWrite: () => void = () => undefined
    const cacheWrite = new Promise<void>((resolve) => {
      resolveWrite = resolve
    })
    mocks.write.mockImplementation(() =>
      mocks.write.mock.calls.length <= 8 ? cacheWrite : Promise.resolve(),
    )
    const requests = Array.from({ length: 8 }, (_, i) =>
      requestImage(String(i)),
    )
    try {
      await vi.waitFor(() => expect(mocks.write).toHaveBeenCalledTimes(8))
      const duplicate = requestImage('0')
      await vi.waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(9))
      mocks.read.mockResolvedValueOnce({
        data: Buffer.from('cached'),
        originalBytes: 6,
        stale: true,
      })
      expect(await (await requestImage('cached')).text()).toBe('cached')
      const before = getTransformCapacity().totals
      const busy = await requestImage('overflow')
      expect(busy.status).toBe(503)
      expect(getTransformCapacity().totals.expired).toBe(before.expired + 1)
      expect(busy.headers.get('retry-after')).toBe('1')
      expect(mocks.fetchOrigin).toHaveBeenCalledTimes(8)
      resolveWrite()
      expect(await (await duplicate).text()).toBe('rendered')
      expect((await requestImage('overflow')).status).toBe(200)
    } finally {
      resolveWrite()
      await Promise.all(requests)
    }
  })

  it('reserves slots for live requests and hands freed prewarm slots to them first', async () => {
    const writes = holdCacheWrites()
    const prewarms = ['p0', 'p1', 'p2', 'p3'].map(prewarmImage)
    const live: Promise<Response>[] = []
    const pending: Promise<Response>[] = []
    try {
      await vi.waitFor(() => expect(mocks.write).toHaveBeenCalledTimes(4))
      const capped = await prewarmImage('p4')
      expect(capped.status).toBe(503)
      expect(capped.headers.get('retry-after')).toBe('1')
      expect(mocks.fetchOrigin).toHaveBeenCalledTimes(4)

      live.push(...['l0', 'l1', 'l2', 'l3'].map(requestImage))
      await vi.waitFor(() => expect(mocks.write).toHaveBeenCalledTimes(8))
      expect(mocks.fetchOrigin).toHaveBeenCalledTimes(8)

      // Duplicates join in-flight work whichever priority started it.
      pending.push(prewarmImage('l0'), requestImage('p0'))
      const queued = requestImage('l4')
      pending.push(queued)
      await vi.waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(12))
      expect(mocks.fetchOrigin).toHaveBeenCalledTimes(8)

      writes.release('p0')
      expect((await prewarms[0]).status).toBe(204)
      await vi.waitFor(() =>
        expect(mocks.write).toHaveBeenLastCalledWith(
          'https://example.test/l4.jpg',
          expect.anything(),
          expect.anything(),
          expect.anything(),
        ),
      )
      expect((await prewarmImage('p5')).status).toBe(503)

      // Once live load drops, background work is admitted again.
      writes.release('p1')
      expect((await prewarms[1]).status).toBe(204)
      pending.push(prewarmImage('p6'))
      await vi.waitFor(() =>
        expect(mocks.fetchOrigin).toHaveBeenCalledTimes(10),
      )
      writes.releaseAll()
      const [duplicatePrewarm, duplicateLive, ...rest] =
        await Promise.all(pending)
      expect(duplicatePrewarm.status).toBe(204)
      expect(await duplicateLive.text()).toBe('rendered')
      expect(rest.every((response) => response.ok)).toBe(true)
      const responses = await Promise.all([...prewarms, ...live])
      expect(responses.every((response) => response.ok)).toBe(true)
      expect(mocks.fetchOrigin).toHaveBeenCalledTimes(10)
    } finally {
      writes.releaseAll()
      await Promise.all([...prewarms, ...live, ...pending])
    }
  })

  it('releases the last background slot after an origin failure', async () => {
    const writes = holdCacheWrites()
    const prewarms = ['p0', 'p1', 'p2'].map(prewarmImage)
    try {
      await vi.waitFor(() => expect(mocks.write).toHaveBeenCalledTimes(3))
      mocks.fetchOrigin.mockRejectedValueOnce(new Error('offline'))
      expect((await prewarmImage('missing')).ok).toBe(false)
      mocks.write.mockResolvedValueOnce(undefined)
      expect((await prewarmImage('replacement')).status).toBe(204)
      expect(mocks.fetchOrigin).toHaveBeenCalledTimes(5)
    } finally {
      writes.releaseAll()
      await Promise.all(prewarms)
    }
  })

  it('serves stale hits without refreshing while prewarm holds the background share', async () => {
    const writes = holdCacheWrites()
    const prewarms = ['p0', 'p1', 'p2', 'p3'].map(prewarmImage)
    const stale = {
      data: Buffer.from('cached'),
      originalBytes: 6,
      stale: true,
    }
    try {
      await vi.waitFor(() => expect(mocks.write).toHaveBeenCalledTimes(4))
      mocks.read.mockResolvedValueOnce(stale)
      expect(await (await requestImage('stale')).text()).toBe('cached')
      expect(mocks.fetchOrigin).toHaveBeenCalledTimes(4)
      mocks.read.mockResolvedValueOnce(stale)
      expect((await prewarmImage('stale')).status).toBe(204)
      expect(mocks.fetchOrigin).toHaveBeenCalledTimes(4)

      writes.release('p0')
      await prewarms[0]
      mocks.read.mockResolvedValueOnce(stale)
      expect(await (await requestImage('stale')).text()).toBe('cached')
      await vi.waitFor(() =>
        expect(mocks.write).toHaveBeenLastCalledWith(
          'https://example.test/stale.jpg',
          expect.anything(),
          expect.anything(),
          expect.anything(),
        ),
      )
    } finally {
      writes.releaseAll()
      await Promise.all(prewarms)
    }
    // Let the detached refresh settle before the next test.
    await vi.waitFor(() => expect(mocks.write).toHaveBeenCalledTimes(5))
  })
})
