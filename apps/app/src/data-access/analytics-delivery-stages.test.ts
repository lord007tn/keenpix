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

const { aggregateRollupSummary, groupRollupsByBucket } = await import(
  './analytics-aggregates'
)
const { aggregateRollupSummary: clickhouseSummary } = await import(
  './clickhouse-analytics'
)

const window = {
  gte: new Date('2026-08-01T00:00:00.000Z'),
  lt: new Date('2026-08-02T00:00:00.000Z'),
  orgId: 'org_1',
}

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
