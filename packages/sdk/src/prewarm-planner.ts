import type { createKeenpixClient, KeenpixPrewarmInput } from './index'

// Limits enforced by POST /api/sdk/v1/projects/:id/prewarm (projectPrewarmSchema).
const MAX_SOURCES_PER_REQUEST = 20
const MAX_WIDTHS_PER_REQUEST = 10
const MAX_VARIANTS_PER_REQUEST = 200
const MAX_WIDTH = 5000
const SUPPORTED_FORMATS = ['auto', 'avif', 'jpeg', 'png', 'webp'] as const
const SUPPORTED_FITS = ['contain', 'cover', 'fill', 'inside'] as const
// Query parameter names that usually carry credentials or expiring signatures.
const SENSITIVE_PARAM =
  /^(x-amz-|x-goog-)|token|signature|^sig$|^kid$|^exp$|expires|auth|secret|passw|session|credential|api[-_]?key|^key$/i

type KeenpixPrewarmFormat = (typeof SUPPORTED_FORMATS)[number]
type KeenpixPrewarmFit = (typeof SUPPORTED_FITS)[number]

/**
 * One aggregated row of observed delivery demand. `quality`, `fit`, and `dpr`
 * are omitted when the observed requests did not set them (project defaults).
 */
export interface KeenpixPrewarmDemand {
  count: number
  dpr?: number
  fit?: string
  format: string
  quality?: number
  source: string
  width: number
}

export type KeenpixPrewarmSkipReason =
  | 'below-min-count'
  | 'invalid-count'
  | 'invalid-entry'
  | 'invalid-source'
  | 'sensitive-source'
  | 'unsupported-dpr'
  | 'unsupported-fit'
  | 'unsupported-format'
  | 'unsupported-quality'
  | 'unsupported-width'

export interface KeenpixPrewarmVariant {
  count: number
  dpr?: number
  fit?: KeenpixPrewarmFit
  format: KeenpixPrewarmFormat
  quality?: number
  source: string
  width: number
}

export interface KeenpixPrewarmPlanOptions {
  demand: readonly KeenpixPrewarmDemand[]
  /** Hard cap on the total number of variants the plan may warm. */
  maxVariants: number
  /** Ignore variants observed fewer times than this. Defaults to 1. */
  minCount?: number
}

function isOneOf<T extends string>(values: readonly T[], value: unknown) {
  return values.some((candidate) => candidate === value)
}

function isIntegerInRange(value: unknown, min: number, max: number) {
  return Number.isInteger(value) && Number(value) >= min && Number(value) <= max
}

function checkDemand(entry: KeenpixPrewarmDemand) {
  if (!entry || typeof entry !== 'object') {
    return 'invalid-entry'
  }
  if (!Number.isSafeInteger(entry.count) || entry.count <= 0) {
    return 'invalid-count'
  }
  if (typeof entry.source !== 'string') {
    return 'invalid-source'
  }
  let url: URL
  try {
    url = new URL(entry.source)
  } catch {
    return 'invalid-source'
  }
  if (
    entry.source !== entry.source.trim() ||
    (url.protocol !== 'http:' && url.protocol !== 'https:')
  ) {
    return 'invalid-source'
  }
  if (
    url.username ||
    url.password ||
    [...url.searchParams.keys()].some((name) => SENSITIVE_PARAM.test(name))
  ) {
    return 'sensitive-source'
  }
  if (!isOneOf(SUPPORTED_FORMATS, entry.format)) {
    return 'unsupported-format'
  }
  if (!isIntegerInRange(entry.width, 1, MAX_WIDTH)) {
    return 'unsupported-width'
  }
  if (
    entry.quality !== undefined &&
    !isIntegerInRange(entry.quality, 30, 100)
  ) {
    return 'unsupported-quality'
  }
  if (entry.fit !== undefined && !isOneOf(SUPPORTED_FITS, entry.fit)) {
    return 'unsupported-fit'
  }
  if (entry.dpr !== undefined && !isIntegerInRange(entry.dpr, 1, 3)) {
    return 'unsupported-dpr'
  }
  return null
}

function compareText(a: string, b: string) {
  if (a < b) {
    return -1
  }
  return a > b ? 1 : 0
}

/**
 * Builds a deterministic, side-effect-free prewarm plan from aggregated demand.
 * Every request's sources × widths × formats product is exactly a set of
 * demanded variants: nothing speculative, nothing substituted, nothing clamped.
 */
export function planPrewarmFromDemand(options: KeenpixPrewarmPlanOptions) {
  const { demand, maxVariants, minCount = 1 } = options
  if (!Array.isArray(demand)) {
    throw new TypeError('demand must be an array of aggregated demand rows.')
  }
  if (!Number.isInteger(maxVariants) || maxVariants < 1) {
    throw new RangeError('maxVariants must be a positive integer.')
  }
  if (!Number.isFinite(minCount) || minCount < 0) {
    throw new RangeError('minCount must be a non-negative number.')
  }

  const skipped: Array<{ index: number; reason: KeenpixPrewarmSkipReason }> = []
  const variants = new Map<
    string,
    { variant: KeenpixPrewarmVariant; rows: number[] }
  >()
  demand.forEach((entry, index) => {
    const reason = checkDemand(entry)
    if (reason) {
      skipped.push({ index, reason })
      return
    }
    const key = JSON.stringify([
      entry.source,
      entry.width,
      entry.format,
      entry.quality ?? null,
      entry.fit ?? null,
      entry.dpr ?? null,
    ])
    const existing = variants.get(key)
    if (existing) {
      existing.variant.count += entry.count
      existing.rows.push(index)
      return
    }
    variants.set(key, {
      rows: [index],
      variant: {
        count: entry.count,
        format: entry.format as KeenpixPrewarmFormat,
        source: entry.source,
        width: entry.width,
        ...(entry.quality === undefined ? {} : { quality: entry.quality }),
        ...(entry.fit === undefined
          ? {}
          : { fit: entry.fit as KeenpixPrewarmFit }),
        ...(entry.dpr === undefined ? {} : { dpr: entry.dpr }),
      },
    })
  })

  for (const [key, { variant, rows }] of variants) {
    if (variant.count < minCount || !Number.isSafeInteger(variant.count)) {
      for (const index of rows) {
        skipped.push({
          index,
          reason:
            variant.count < minCount ? 'below-min-count' : 'invalid-count',
        })
      }
      variants.delete(key)
    }
  }
  skipped.sort((a, b) => a.index - b.index)

  // Highest demand first; ties break on the variant key, never on input order.
  const ranked = [...variants.entries()]
    .sort(
      ([keyA, a], [keyB, b]) =>
        b.variant.count - a.variant.count || compareText(keyA, keyB),
    )
    .map(([, { variant }]) => variant)
  const selected = ranked.slice(0, maxVariants)
  const overBudget = ranked.slice(maxVariants)

  // Group by everything a single request shares, then by identical width sets,
  // so each request stays an exact product: 1 format × its widths × its sources.
  const widthGroups = new Map<
    string,
    {
      base: Omit<KeenpixPrewarmInput, 'sources' | 'widths'>
      rank: number
      source: string
      widths: number[]
    }
  >()
  selected.forEach((variant, rank) => {
    const key = JSON.stringify([
      variant.source,
      variant.format,
      variant.quality ?? null,
      variant.fit ?? null,
      variant.dpr ?? null,
    ])
    const group = widthGroups.get(key) ?? {
      base: {
        formats: [variant.format],
        ...(variant.quality === undefined ? {} : { quality: variant.quality }),
        ...(variant.fit === undefined ? {} : { fit: variant.fit }),
        ...(variant.dpr === undefined ? {} : { dpr: variant.dpr }),
      },
      rank,
      source: variant.source,
      widths: [],
    }
    group.widths.push(variant.width)
    widthGroups.set(key, group)
  })

  const sourceGroups = new Map<
    string,
    {
      base: Omit<KeenpixPrewarmInput, 'sources' | 'widths'>
      entries: Array<{ rank: number; source: string }>
      widths: number[]
    }
  >()
  for (const group of widthGroups.values()) {
    const widths = [...group.widths].sort((a, b) => a - b)
    for (
      let start = 0;
      start < widths.length;
      start += MAX_WIDTHS_PER_REQUEST
    ) {
      const chunk = widths.slice(start, start + MAX_WIDTHS_PER_REQUEST)
      const key = JSON.stringify([group.base, chunk])
      const sourceGroup = sourceGroups.get(key) ?? {
        base: group.base,
        entries: [],
        widths: chunk,
      }
      sourceGroup.entries.push({ rank: group.rank, source: group.source })
      sourceGroups.set(key, sourceGroup)
    }
  }

  const rankedRequests: Array<{ rank: number; request: KeenpixPrewarmInput }> =
    []
  for (const group of sourceGroups.values()) {
    const perRequest = Math.min(
      MAX_SOURCES_PER_REQUEST,
      Math.floor(MAX_VARIANTS_PER_REQUEST / group.widths.length),
    )
    for (let start = 0; start < group.entries.length; start += perRequest) {
      const entries = group.entries.slice(start, start + perRequest)
      rankedRequests.push({
        rank: entries[0].rank,
        request: {
          ...group.base,
          sources: entries.map((entry) => entry.source),
          widths: group.widths,
        },
      })
    }
  }
  const requests = rankedRequests
    .sort((a, b) => a.rank - b.rank)
    .map((entry) => entry.request)

  return {
    overBudget,
    requests,
    selected,
    skipped,
    variantCount: selected.length,
  }
}

export type KeenpixPrewarmPlan = ReturnType<typeof planPrewarmFromDemand>

type KeenpixPrewarmResult = Awaited<
  ReturnType<ReturnType<typeof createKeenpixClient>['prewarm']>
>

/**
 * Sends a plan's requests one at a time through the existing prewarm API.
 * Stops at the first failure and reports what was already accepted.
 */
export async function runPrewarmPlan(
  client: Pick<ReturnType<typeof createKeenpixClient>, 'prewarm'>,
  projectId: string,
  plan: Pick<KeenpixPrewarmPlan, 'requests'>,
) {
  const completed: Array<{
    request: KeenpixPrewarmInput
    result: KeenpixPrewarmResult
  }> = []
  for (const request of plan.requests) {
    try {
      completed.push({
        request,
        result: await client.prewarm(projectId, request),
      })
    } catch (error) {
      return {
        completed,
        failed: { error, request },
        remaining: plan.requests.slice(completed.length + 1),
      }
    }
  }
  return { completed, failed: null, remaining: [] }
}
