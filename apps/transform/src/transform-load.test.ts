import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createTransformApp } from './app'
import { handleTransformRequest } from './transform'

const mocks = vi.hoisted(() => ({
  fetchOrigin: vi.fn(),
  read: vi.fn(),
  write: vi.fn(),
}))

vi.mock('@keenpix/transform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@keenpix/transform')>()),
  assertSafeOrigin: vi.fn(),
  fetchOriginImage: mocks.fetchOrigin,
  transformImage: async () => ({ data: Buffer.from('rendered') }),
}))
vi.mock('@keenpix/cache', () => ({
  createTransformCache: () => ({
    buildKey: (input: { url: string }) => input.url,
    cacheControl: 'public',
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
vi.mock('@keenpix/database', () => ({ prisma: {} }))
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

describe('image transform concurrency', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.fetchOrigin.mockResolvedValue(Buffer.from('origin'))
    mocks.read.mockResolvedValue(null)
    mocks.write.mockResolvedValue(undefined)
  })

  it('absorbs bursts, coalesces waiting requests and rejects excess without fetching', async () => {
    let release: () => void = () => undefined
    const blocked = new Promise<void>((resolve) => {
      release = resolve
    })
    mocks.write.mockReturnValue(blocked)
    const requests = Array.from({ length: 40 }, (_, i) =>
      requestImage(String(i)),
    )
    try {
      await vi.waitFor(() => expect(mocks.write).toHaveBeenCalledTimes(8))
      const duplicate = requestImage('39')
      const full = await requestImage('overflow')
      expect(full.status).toBe(503)
      expect(full.headers.get('retry-after')).toBe('1')
      const prewarm = await createTransformApp().request(
        '/v1/transforms/prewarm',
        {
          method: 'POST',
          headers: {
            authorization: 'Bearer test-worker',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            version: 1,
            projectId: 'project',
            src: 'https://example.test/background.jpg',
            correlationId: 'test-request',
            params: {},
            accept: 'image/webp',
            requestedAt: '2026-12-19T00:00:00Z',
          }),
        },
      )
      expect(prewarm.status).toBe(503)
      expect(prewarm.headers.get('retry-after')).toBe('1')
      expect(mocks.fetchOrigin).toHaveBeenCalledTimes(8)
      release()
      const responses = await Promise.all([...requests, duplicate])
      expect(responses.every((response) => response.status === 200)).toBe(true)
      expect(mocks.fetchOrigin).toHaveBeenCalledTimes(40)
    } finally {
      release()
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
      const busy = await requestImage('overflow')
      expect(busy.status).toBe(503)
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
})
