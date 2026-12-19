import { beforeEach, describe, expect, it, vi } from 'vitest'

const groupBy = vi.hoisted(() => vi.fn())
const queryRows = vi.hoisted(() => vi.fn())

vi.mock('@keenpix/clickhouse/query', () => ({ queryRows }))
vi.mock('@keenpix/clickhouse/schema', () => ({
  ensureClickhouseSchemaReady: vi.fn(),
}))

vi.mock('@keenpix/database', () => ({
  prisma: { analyticsRollupHourly: { groupBy } },
}))

const { aggregateRollupSummary, groupRollupsByBucket, listTopImages } =
  await import('./analytics-aggregates')
const {
  aggregateRollupSummary: clickhouseSummary,
  listTopImages: clickhouseImages,
} = await import('./clickhouse-analytics')

const window = {
  gte: new Date('2026-08-01T00:00:00.000Z'),
  lt: new Date('2026-08-02T00:00:00.000Z'),
  orgId: 'org_1',
}

describe('top images', () => {
  const scope = {
    ...window,
    projectId: 'gallery',
    filters: { format: ['webp'] },
  }

  it.each([
    'requests',
    'bytes',
  ] as const)('ranks by %s before limiting Postgres groups', async (metric) => {
    groupBy.mockResolvedValueOnce([
      {
        sourceHost: 'a.example',
        path: '/logo.png',
        _sum: { requests: 4, bytesOut: 9000n },
      },
      {
        sourceHost: 'b.example',
        path: '/logo.png',
        _sum: { requests: 3, bytesOut: 1200n },
      },
      {
        sourceHost: '',
        path: 'a.example/logo.png',
        _sum: { requests: 1, bytesOut: 500n },
      },
    ])
    expect(await listTopImages(scope, metric)).toEqual([
      { sourceHost: 'a.example', label: '/logo.png', requests: 4, bytes: 9000 },
      { sourceHost: 'b.example', label: '/logo.png', requests: 3, bytes: 1200 },
      { sourceHost: '', label: 'a.example/logo.png', requests: 1, bytes: 500 },
    ])
    expect(groupBy).toHaveBeenLastCalledWith({
      by: ['sourceHost', 'path'],
      where: {
        orgId: 'org_1',
        projectId: 'gallery',
        format: { in: ['webp'] },
        bucketStart: { gte: window.gte, lt: window.lt },
      },
      _sum: { requests: true, bytesOut: true },
      orderBy: [
        { _sum: { [metric === 'bytes' ? 'bytesOut' : 'requests']: 'desc' } },
        { sourceHost: 'asc' },
        { path: 'asc' },
      ],
      take: 8,
    })
  })

  it.each([
    'requests',
    'bytes',
  ] as const)('ranks by %s over the same ClickHouse window', async (metric) => {
    queryRows.mockResolvedValueOnce([
      {
        sourceHost: 'a.example',
        label: '/hero.png',
        requests: '2',
        bytes: '3000000',
      },
      {
        sourceHost: '',
        label: 'a.example/hero.png',
        requests: '1',
        bytes: '500',
      },
    ])
    expect(await clickhouseImages(scope, metric)).toEqual([
      {
        sourceHost: 'a.example',
        label: '/hero.png',
        requests: 2,
        bytes: 3_000_000,
      },
      { sourceHost: '', label: 'a.example/hero.png', requests: 1, bytes: 500 },
    ])
    const [sql, params] = queryRows.mock.calls.at(-1) ?? []
    expect(sql).toContain('source_host AS sourceHost, path AS label')
    expect(sql.replace(/\s+/g, ' ')).toContain(
      `GROUP BY source_host, path ORDER BY ${metric} DESC, source_host ASC, path ASC LIMIT 8`,
    )
    expect(params).toMatchObject({
      orgId: 'org_1',
      projectId: 'gallery',
      formats: ['webp'],
      gte: '2026-08-01 00:00:00.000',
      lt: '2026-08-02 00:00:00.000',
    })
  })
})

describe('analytics delivery stages', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('excludes legacy failed rows from cache and optimization totals', async () => {
    groupBy.mockResolvedValue([
      {
        status: 200,
        _sum: {
          requests: 9,
          cachedRequests: 6,
          optimizedRequests: 3,
        },
      },
      {
        status: 500,
        _sum: {
          requests: 1,
          cachedRequests: 0,
          optimizedRequests: 1,
        },
      },
    ])

    await expect(aggregateRollupSummary(window)).resolves.toMatchObject({
      requests: 10,
      statusCounts: [
        { status: 200, requests: 9 },
        { status: 500, requests: 1 },
      ],
      successfulRequests: 9,
      cachedRequests: 6,
      optimizedRequests: 3,
    })
  })

  it('reads scoped status counts from the same ClickHouse query as the totals', async () => {
    queryRows.mockResolvedValueOnce([
      {
        requests: 30,
        successfulRequests: 20,
        statusCounts: { '200': 20, '502': 3, '503': 7 },
      },
    ])
    const result = await clickhouseSummary({ ...window, projectId: 'gallery' })
    expect(queryRows).toHaveBeenCalledOnce()
    const [sql, params] = queryRows.mock.calls[0]
    expect(sql).toContain('sumMap(map(status, toUInt64(1)))')
    expect(params).toMatchObject({ orgId: 'org_1', projectId: 'gallery' })
    expect(result.statusCounts).toEqual([
      { status: 200, requests: 20 },
      { status: 502, requests: 3 },
      { status: 503, requests: 7 },
    ])
    expect(result.requests).toBe(30)
    expect(result.successfulRequests).toBe(20)
  })

  it('keeps hourly stages equal to successful deliveries', async () => {
    const bucketStart = new Date('2026-08-01T12:00:00.000Z')
    groupBy.mockResolvedValue([
      {
        bucketStart,
        status: 200,
        _sum: {
          requests: 9,
          cachedRequests: 6,
          optimizedRequests: 3,
        },
      },
      {
        bucketStart,
        status: 502,
        _sum: {
          requests: 1,
          cachedRequests: 0,
          optimizedRequests: 1,
        },
      },
    ])

    await expect(groupRollupsByBucket(window)).resolves.toMatchObject([
      {
        bucketStart,
        requests: 10,
        cachedRequests: 6,
        optimizedRequests: 3,
      },
    ])
  })
})
