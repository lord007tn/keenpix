import { describe, expect, it } from 'vitest'
import {
  createKeenpixClient,
  KeenpixApiError,
  type KeenpixPrewarmDemand,
  planPrewarmFromDemand,
  runPrewarmPlan,
} from './index'

const hero = 'https://cdn.example.com/hero.jpg'
const card = 'https://cdn.example.com/card.jpg'

function expandRequest(request: {
  dpr?: number
  fit?: string
  formats?: string[]
  quality?: number
  sources: string[]
  widths?: number[]
}) {
  return request.sources.flatMap((source) =>
    (request.widths ?? []).flatMap((width) =>
      (request.formats ?? []).map((format) =>
        JSON.stringify([
          source,
          width,
          format,
          request.quality,
          request.fit,
          request.dpr,
        ]),
      ),
    ),
  )
}

describe('planPrewarmFromDemand', () => {
  it('applies the popularity threshold after combining identical observations', () => {
    const row = { count: 6, format: 'avif', source: hero, width: 640 }
    const plan = planPrewarmFromDemand({
      demand: [row, row, { ...row, source: card }],
      maxVariants: 1,
      minCount: 10,
    })
    expect(plan.selected).toEqual([{ ...row, count: 12 }])
    expect(plan.skipped).toEqual([{ index: 2, reason: 'below-min-count' }])
  })

  it('warms exactly the demanded combinations without a cross product', () => {
    const plan = planPrewarmFromDemand({
      demand: [
        { count: 90, format: 'avif', source: hero, width: 1280 },
        { count: 40, format: 'webp', source: hero, width: 640 },
        { count: 30, format: 'avif', quality: 60, source: card, width: 320 },
      ],
      maxVariants: 10,
    })

    expect(plan.requests).toEqual([
      { formats: ['avif'], sources: [hero], widths: [1280] },
      { formats: ['webp'], sources: [hero], widths: [640] },
      { formats: ['avif'], quality: 60, sources: [card], widths: [320] },
    ])
    expect(plan.variantCount).toBe(3)
    expect(plan.requests.flatMap(expandRequest)).toHaveLength(3)
  })

  it('merges identical width sets across sources and aggregates duplicate rows', () => {
    const plan = planPrewarmFromDemand({
      demand: [
        { count: 5, format: 'webp', source: hero, width: 640 },
        { count: 5, format: 'webp', source: hero, width: 1280 },
        { count: 4, format: 'webp', source: card, width: 640 },
        { count: 4, format: 'webp', source: card, width: 1280 },
        { count: 3, format: 'webp', source: hero, width: 640 },
      ],
      maxVariants: 10,
    })

    expect(plan.requests).toEqual([
      { formats: ['webp'], sources: [hero, card], widths: [640, 1280] },
    ])
    expect(plan.selected[0]).toEqual({
      count: 8,
      format: 'webp',
      source: hero,
      width: 640,
    })
  })

  it('keeps the highest-demand variants within the budget and reports the rest', () => {
    const plan = planPrewarmFromDemand({
      demand: [
        { count: 1, format: 'avif', source: hero, width: 320 },
        { count: 50, format: 'avif', source: hero, width: 1920 },
        { count: 20, format: 'webp', source: card, width: 640 },
      ],
      maxVariants: 2,
    })

    expect(plan.selected.map((variant) => variant.count)).toEqual([50, 20])
    expect(plan.overBudget).toEqual([
      { count: 1, format: 'avif', source: hero, width: 320 },
    ])
    expect(plan.requests.flatMap(expandRequest)).toHaveLength(2)
  })

  it('is deterministic regardless of input order', () => {
    const demand: KeenpixPrewarmDemand[] = [
      { count: 10, format: 'avif', source: card, width: 640 },
      { count: 10, format: 'avif', source: hero, width: 640 },
      { count: 10, format: 'webp', source: hero, width: 320 },
      {
        count: 7,
        dpr: 2,
        fit: 'cover',
        format: 'jpeg',
        source: hero,
        width: 400,
      },
    ]
    const forward = planPrewarmFromDemand({ demand, maxVariants: 3 })
    const reversed = planPrewarmFromDemand({
      demand: [...demand].reverse(),
      maxVariants: 3,
    })

    expect(reversed.requests).toEqual(forward.requests)
    expect(reversed.selected).toEqual(forward.selected)
  })

  it('skips unsupported, unknown, and private inputs instead of guessing', () => {
    const demand = [
      { count: 1, format: 'gif', source: hero, width: 640 },
      { count: 1, format: 'webp', source: hero, width: 640.5 },
      { count: 1, format: 'webp', source: hero, width: 9000 },
      { count: 1, format: 'webp', quality: 10, source: hero, width: 640 },
      { count: 1, fit: 'crop', format: 'webp', source: hero, width: 640 },
      { count: 1, dpr: 1.5, format: 'webp', source: hero, width: 640 },
      { count: 1, format: 'webp', source: '/hero.jpg', width: 640 },
      {
        count: 1,
        format: 'webp',
        source: 'ftp://cdn.example.com/a.jpg',
        width: 640,
      },
      {
        count: 1,
        format: 'webp',
        source: `${hero}?X-Amz-Signature=abc`,
        width: 640,
      },
      { count: 1, format: 'webp', source: `${hero}?token=abc`, width: 640 },
      {
        count: 1,
        format: 'webp',
        source: 'https://user:pw@cdn.example.com/a.jpg',
        width: 640,
      },
      { count: 0, format: 'webp', source: hero, width: 640 },
      { count: Number.NaN, format: 'webp', source: hero, width: 640 },
      { count: 2, format: 'webp', source: hero, width: 640 },
      null,
    ] as unknown as KeenpixPrewarmDemand[]

    const plan = planPrewarmFromDemand({ demand, maxVariants: 10, minCount: 3 })

    expect(plan.requests).toEqual([])
    expect(plan.skipped.map((entry) => entry.reason)).toEqual([
      'unsupported-format',
      'unsupported-width',
      'unsupported-width',
      'unsupported-quality',
      'unsupported-fit',
      'unsupported-dpr',
      'invalid-source',
      'invalid-source',
      'sensitive-source',
      'sensitive-source',
      'sensitive-source',
      'invalid-count',
      'invalid-count',
      'below-min-count',
      'invalid-entry',
    ])
    // Skips identify rows by index only, so source URLs never leak into reports.
    expect(JSON.stringify(plan.skipped)).not.toContain('example.com')
  })

  it('never sends demand counts and always pins formats and widths', () => {
    const plan = planPrewarmFromDemand({
      demand: [{ count: 999, format: 'auto', source: hero, width: 800 }],
      maxVariants: 1,
    })
    expect(JSON.stringify(plan.requests)).not.toContain('999')
    expect(plan.requests).toEqual([
      { formats: ['auto'], sources: [hero], widths: [800] },
    ])
  })

  it('splits requests to stay inside the prewarm API limits', () => {
    const widths = Array.from({ length: 12 }, (_, index) => 100 * (index + 1))
    const sources = Array.from(
      { length: 25 },
      (_, index) =>
        `https://cdn.example.com/${String(index).padStart(2, '0')}.jpg`,
    )
    const demand = sources.flatMap((source) =>
      widths.map((width) => ({ count: 1, format: 'webp', source, width })),
    )
    const plan = planPrewarmFromDemand({ demand, maxVariants: 1000 })

    for (const request of plan.requests) {
      expect(request.sources.length).toBeLessThanOrEqual(20)
      expect(request.widths?.length).toBeLessThanOrEqual(10)
      expect(expandRequest(request).length).toBeLessThanOrEqual(200)
    }
    const planned = plan.requests.flatMap(expandRequest)
    expect(planned).toHaveLength(300)
    expect(new Set(planned).size).toBe(300)
  })

  it('rejects an unbounded or invalid budget', () => {
    expect(() =>
      planPrewarmFromDemand({
        demand: [],
        maxVariants: Number.POSITIVE_INFINITY,
      }),
    ).toThrow(RangeError)
    expect(() => planPrewarmFromDemand({ demand: [], maxVariants: 0 })).toThrow(
      RangeError,
    )
  })
})

describe('runPrewarmPlan', () => {
  it('sends each planned request through the existing prewarm endpoint', async () => {
    const bodies: unknown[] = []
    const urls: string[] = []
    const client = createKeenpixClient({
      apiKey: 'secret-key',
      baseUrl: 'https://keenpix.example.com',
      fetch: (input, init) => {
        urls.push(String(input))
        bodies.push(JSON.parse(String(init?.body)))
        return Promise.resolve(
          Response.json(
            { prewarm: { accepted: true, sourceCount: 1, variantCount: 1 } },
            { status: 202 },
          ),
        )
      },
    })
    const plan = planPrewarmFromDemand({
      demand: [
        { count: 2, format: 'avif', source: hero, width: 640 },
        { count: 1, format: 'webp', source: hero, width: 640 },
      ],
      maxVariants: 5,
    })

    const run = await runPrewarmPlan(client, 'project_1', plan)

    expect(run.failed).toBeNull()
    expect(run.completed).toHaveLength(2)
    expect(urls).toEqual([
      'https://keenpix.example.com/api/sdk/v1/projects/project_1/prewarm',
      'https://keenpix.example.com/api/sdk/v1/projects/project_1/prewarm',
    ])
    expect(bodies).toEqual(plan.requests)
  })

  it('stops at the first failure and returns the unsent requests', async () => {
    let calls = 0
    const client = {
      prewarm: () => {
        calls += 1
        return calls === 2
          ? Promise.reject(new KeenpixApiError(429, { error: 'Slow down' }))
          : Promise.resolve({ accepted: true, sourceCount: 1, variantCount: 1 })
      },
    }
    const plan = planPrewarmFromDemand({
      demand: [
        { count: 3, format: 'avif', source: hero, width: 640 },
        { count: 2, format: 'webp', source: hero, width: 640 },
        { count: 1, format: 'jpeg', source: hero, width: 640 },
      ],
      maxVariants: 5,
    })

    const run = await runPrewarmPlan(client, 'project_1', plan)

    expect(calls).toBe(2)
    expect(run.completed).toHaveLength(1)
    expect(run.failed?.request).toEqual(plan.requests[1])
    expect(run.failed?.error).toBeInstanceOf(KeenpixApiError)
    expect(run.remaining).toEqual([plan.requests[2]])
  })
})
