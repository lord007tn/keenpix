import { createRequestEventBuffer } from '@keenpix/analytics'
import { createTransformCache } from '@keenpix/cache'
import { createImageMeasurementBuffer } from '@keenpix/database/image-measurement'
import { createLogger } from '@keenpix/logger'
import {
  assertAllowedOrigin,
  assertSafeOrigin,
  fetchOriginImage,
  getContentType,
  getPublicTransformErrorMessage,
  getTransformErrorStatus,
  isActivationDelivery,
  isExternalImageSource,
  type OutputFormat,
  optimizeSvgImage,
  parseTransformParams,
  type SafeOrigin,
  TransformError,
  type TransformOptions,
  transformImage,
  verifyTransformSignature,
  type WatermarkPosition,
} from '@keenpix/transform'
import {
  getProjectIdByCustomHostname,
  getTransformProject,
  orgCanServe,
} from './data-access'
import {
  EDGE_PROJECT_HEADER,
  getTrustedEdgeRequest,
  validateEdgePartition,
} from './edge-request'
import { env } from './env'

const logger = createLogger()
const measurement = createImageMeasurementBuffer(logger)
const analytics = createRequestEventBuffer({ logger })
const MAX_ACTIVE_TRANSFORMS = 8
const MAX_WAITING_TRANSFORMS = 64
// Prewarms and stale refreshes never wait and may hold only this many active
// slots, so live requests always keep the rest of the capacity.
const MAX_BACKGROUND_TRANSFORMS = 4
const MAX_OVERLAPPING_WRITES = 4
const MAX_OVERLAPPING_OUTPUT_BYTES = 1024 * 1024
const MAX_WAIT_MS = 2500
const waiting = new Set<() => boolean>()
const capacityTotals = {
  queued: 0,
  expired: 0,
  rejected: 0,
  prewarmDeferred: 0,
  sourceJoins: 0,
  watermarkJoins: 0,
}
let active = 0
let activeBackground = 0
let overlappingWrites = 0
const inflight = new Map<string, ReturnType<typeof renderTransform>>()
const downloads = new Map<string, Promise<Buffer>>()
const LEADING_SLASHES_RE = /^\/+/

const s3 =
  env.KEENPIX_CACHE_S3_ACCESS_KEY_ID &&
  env.KEENPIX_CACHE_S3_BUCKET &&
  env.KEENPIX_CACHE_S3_ENDPOINT &&
  env.KEENPIX_CACHE_S3_SECRET_ACCESS_KEY
    ? {
        accessKeyId: env.KEENPIX_CACHE_S3_ACCESS_KEY_ID,
        bucket: env.KEENPIX_CACHE_S3_BUCKET,
        endpoint: env.KEENPIX_CACHE_S3_ENDPOINT,
        region: env.KEENPIX_CACHE_S3_REGION,
        secretAccessKey: env.KEENPIX_CACHE_S3_SECRET_ACCESS_KEY,
      }
    : undefined

export const transformCache = createTransformCache({
  cacheControl: env.KEENPIX_CACHE_CONTROL,
  deleteAfterMs: env.KEENPIX_CACHE_DELETE_AFTER_MS,
  dir: env.KEENPIX_CACHE_DIR,
  dragonflyMaxBytes: env.KEENPIX_CACHE_DRAGONFLY_MAX_BYTES,
  maxBytes: env.KEENPIX_CACHE_MAX_BYTES,
  memoryMaxBytes: env.KEENPIX_MEMORY_CACHE_MAX_BYTES,
  redisUrl: env.KEENPIX_CACHE_REDIS_URL,
  s3,
  staleMs: env.KEENPIX_CACHE_STALE_MS,
})

function sourcePath(src: string) {
  try {
    return new URL(src).pathname
  } catch {
    return src.slice(0, 200)
  }
}

function sourceHost(src: string) {
  try {
    return new URL(src).hostname
  } catch {
    return
  }
}

// Each variant validates its own origin before joining. Redirects use the
// initiating download's allowlist, so it must match too. Drop the entry as
// soon as the fetch settles, before encoding or writing any variant.
function downloadImage(
  input: { projectId: string; allowedOrigins: string[] },
  origin: SafeOrigin,
  kind: 'source' | 'watermark',
) {
  const key = JSON.stringify([
    input.projectId,
    kind,
    origin.url.href,
    origin.ip,
    input.allowedOrigins,
  ])
  const pending = downloads.get(key)
  if (pending) {
    if (kind === 'source') {
      capacityTotals.sourceJoins++
    } else {
      capacityTotals.watermarkJoins++
    }
    return { pending, shared: true }
  }
  const work = fetchOriginImage(origin, input.allowedOrigins, {
    maxBytes:
      kind === 'source'
        ? env.KEENPIX_MAX_ORIGIN_BYTES
        : env.KEENPIX_MAX_WATERMARK_BYTES,
    timeoutMs: env.KEENPIX_ORIGIN_TIMEOUT_MS,
  }).finally(() => downloads.delete(key))
  downloads.set(key, work)
  return { pending: work, shared: false }
}

async function renderTransform(input: {
  allowedOrigins: string[]
  format: OutputFormat
  projectId: string
  src: string
  transformOptions: TransformOptions
}) {
  const origin = await assertSafeOrigin(input.src, input.allowedOrigins)
  const download = downloadImage(input, origin, 'source')
  // Keep this slot until both downloads have settled, even if one fails.
  const [source, watermark] = await Promise.allSettled([
    download.pending,
    input.transformOptions.watermark && input.format !== 'svg'
      ? assertSafeOrigin(
          input.transformOptions.watermark.url,
          input.allowedOrigins,
        ).then(
          (watermarkOrigin) =>
            downloadImage(input, watermarkOrigin, 'watermark').pending,
        )
      : undefined,
  ])
  if (source.status === 'rejected') {
    throw source.reason
  }
  if (watermark.status === 'rejected') {
    throw watermark.reason
  }
  const originBytes = source.value
  try {
    const out =
      input.format === 'svg'
        ? optimizeSvgImage(originBytes)
        : (
            await transformImage(originBytes, input.transformOptions, {
              avifEffort: env.KEENPIX_AVIF_EFFORT,
              maxDimension: env.KEENPIX_MAX_DIMENSION,
              maxInputPixels: env.KEENPIX_MAX_INPUT_PIXELS,
              watermarkBytes: watermark.value,
            })
          ).data
    return {
      bytesIn: download.shared ? 0 : originBytes.byteLength,
      originalBytes: originBytes.byteLength,
      out,
    }
  } catch (error) {
    if (error instanceof TransformError) {
      throw error
    }
    throw new TransformError('Origin is not a valid image', 502)
  }
}

function hasBackgroundCapacity() {
  return (
    active < MAX_ACTIVE_TRANSFORMS &&
    activeBackground < MAX_BACKGROUND_TRANSFORMS
  )
}

export function getTransformCapacity() {
  return {
    active,
    activeBackground,
    waiting: waiting.size,
    overlappingWrites,
    maxActive: MAX_ACTIVE_TRANSFORMS,
    maxWaiting: MAX_WAITING_TRANSFORMS,
    maxWaitMs: MAX_WAIT_MS,
    totals: { ...capacityTotals },
  }
}

function handOffToWaiter() {
  // A busy event loop may deliver a slot before an overdue timeout callback.
  for (const start of waiting) {
    if (start()) {
      return true
    }
  }
  return false
}

async function runTransform(
  input: Parameters<typeof renderTransform>[0] & {
    background: boolean
    cacheKey: string
  },
) {
  let handedOff = false
  if (active < MAX_ACTIVE_TRANSFORMS) {
    active++
  } else {
    // Only hold the request options while waiting. Download and decode after
    // a running transform passes its slot directly to the oldest waiter.
    await new Promise<void>((resolve, reject) => {
      const deadline = performance.now() + MAX_WAIT_MS
      const expire = () => {
        waiting.delete(start)
        capacityTotals.expired++
        reject(
          new TransformError('Image transform is busy. Retry shortly.', 503),
        )
      }
      const start = () => {
        clearTimeout(timer)
        if (performance.now() >= deadline) {
          expire()
          return false
        }
        waiting.delete(start)
        resolve()
        return true
      }
      const timer = setTimeout(expire, MAX_WAIT_MS)
      waiting.add(start)
      capacityTotals.queued++
    })
  }
  if (input.background) {
    activeBackground++
  }
  try {
    const result = await renderTransform(input)
    // Reuse the slot only for a live waiter. Keep this key in flight until
    // storage settles, and bound the extra buffers retained during slow writes.
    if (
      !input.background &&
      overlappingWrites < MAX_OVERLAPPING_WRITES &&
      result.out.buffer.byteLength <= MAX_OVERLAPPING_OUTPUT_BYTES &&
      handOffToWaiter()
    ) {
      handedOff = true
      overlappingWrites++
    }
    await transformCache
      .write(input.cacheKey, input.format, result.out, result.originalBytes)
      .catch((error) => logger.warn({ error }, 'cache write failed'))
    return result
  } finally {
    if (input.background) {
      activeBackground--
    }
    if (handedOff) {
      overlappingWrites--
    } else if (!handOffToWaiter()) {
      active--
    }
  }
}

function createTransform(input: Parameters<typeof runTransform>[0]) {
  const work = runTransform(input)
  inflight.set(input.cacheKey, work)
  work.finally(() => inflight.delete(input.cacheKey)).catch(() => undefined)
  return work
}

async function readOrCreateTransform(
  input: Omit<Parameters<typeof createTransform>[0], 'background'> & {
    prewarm: boolean
  },
) {
  const cached = await transformCache.read(input.cacheKey, input.format)
  if (cached) {
    if (
      cached.stale &&
      hasBackgroundCapacity() &&
      !inflight.has(input.cacheKey)
    ) {
      createTransform({ ...input, background: true }).catch((error) =>
        logger.warn(
          { error, path: sourcePath(input.src) },
          'stale image refresh failed',
        ),
      )
    }
    return {
      bytesIn: 0,
      cached: true,
      originalBytes: cached.originalBytes,
      out: cached.data,
    }
  }
  const existing = inflight.get(input.cacheKey)
  if (existing) {
    const result = await existing
    return {
      ...result,
      bytesIn: 0,
      cached: false,
    }
  }
  if (
    input.prewarm
      ? !hasBackgroundCapacity()
      : active >= MAX_ACTIVE_TRANSFORMS &&
        waiting.size >= MAX_WAITING_TRANSFORMS
  ) {
    if (input.prewarm) {
      capacityTotals.prewarmDeferred++
    } else {
      capacityTotals.rejected++
    }
    throw new TransformError('Image transform is busy. Retry shortly.', 503)
  }
  const result = await createTransform({ ...input, background: input.prewarm })
  return { ...result, cached: false }
}

export async function optimizeProjectImage(input: {
  accept: string
  clientHints?: {
    dpr?: string | null
    viewportWidth?: string | null
    width?: string | null
  }
  country?: string
  projectId: string
  recordLog?: boolean
  recordActivation?: boolean
  searchParams: URLSearchParams
  src: string
  startedAt?: number
  trusted?: boolean
}) {
  const startedAt = input.startedAt ?? performance.now()
  const project = await getTransformProject(input.projectId)
  if (!project) {
    throw new TransformError('Unknown project', 404)
  }
  if (!(await orgCanServe(project.orgId, env.KEENPIX_MODE === 'cloud'))) {
    throw new TransformError(
      'This project is not entitled to serve images',
      402,
    )
  }
  if (
    project.requireSignedUrls &&
    !input.trusted &&
    !(
      project.signingSecret &&
      verifyTransformSignature(
        project.signingSecret,
        input.src,
        input.searchParams,
        {
          keyVersion: project.signingKeyVersion,
          maxTtlSeconds: project.signedUrlTtlSeconds,
          requireExpiration: Boolean(project.signedUrlTtlSeconds),
        },
      )
    )
  ) {
    throw new TransformError('Missing or invalid URL signature', 403)
  }

  const options = parseTransformParams(
    input.searchParams,
    input.accept,
    {
      autoFormat: project.autoFormat,
      defaultDpr: project.defaultDpr,
      defaultFit: project.defaultFit as TransformOptions['fit'],
      defaultQuality: project.defaultQuality,
      maxWidth: project.maxWidth,
    },
    input.clientHints,
  )
  let status = 200
  let cached = false
  let bytesIn = 0
  let bytesOut = 0
  let originalBytes = 0
  try {
    assertAllowedOrigin(input.src, project.allowedOrigins)
    const transformOptions = {
      ...options,
      stripMetadata: project.stripMetadata,
      watermark:
        project.watermarkEnabled && project.watermarkUrl
          ? {
              margin: project.watermarkMargin,
              opacity: project.watermarkOpacity,
              position: project.watermarkPosition as WatermarkPosition,
              scale: project.watermarkScale,
              url: project.watermarkUrl,
            }
          : undefined,
    }
    const result = await readOrCreateTransform({
      allowedOrigins: project.allowedOrigins,
      projectId: project.id,
      prewarm: input.trusted === true,
      cacheKey: transformCache.buildKey({
        projectId: project.id,
        transformOptions,
        url: input.src,
      }),
      format: options.format,
      src: input.src,
      transformOptions,
    })
    cached = result.cached
    bytesIn = result.bytesIn
    bytesOut = result.out.byteLength
    originalBytes = result.originalBytes
    return {
      body: result.out,
      cached,
      contentDpr:
        input.searchParams.get('dpr') === 'auto' ? options.dpr : undefined,
      format: options.format,
    }
  } catch (error) {
    status = getTransformErrorStatus(error)
    if (status >= 500) {
      logger.error(
        { error, path: sourcePath(input.src) },
        'image transform failed',
      )
    }
    throw error
  } finally {
    if (input.recordLog !== false) {
      analytics.enqueue({
        bytesIn,
        bytesOut,
        bytesSaved: Math.max(0, originalBytes - bytesOut),
        cached,
        country: input.country ?? '',
        format: options.format,
        latencyMs: Math.round(performance.now() - startedAt),
        orgId: project.orgId,
        path: sourcePath(input.src),
        projectId: project.id,
        quality: options.quality,
        sourceHost: sourceHost(input.src),
        status,
        width: options.width,
      })
      if (
        input.recordActivation &&
        !input.trusted &&
        env.KEENPIX_MODE === 'cloud' &&
        status === 200 &&
        bytesOut > 0
      ) {
        measurement.enqueue({
          projectId: project.id,
          orgId: project.orgId,
          external: isExternalImageSource(
            sourceHost(input.src),
            env.KEENPIX_APP_URL,
          ),
        })
      }
    }
  }
}

export async function handleTransformRequest(
  request: Request,
  pathSource?: string,
) {
  const startedAt = performance.now()
  const url = new URL(request.url)
  const searchParams = url.searchParams
  const src = pathSource
    ? decodeSourcePath(pathSource)
    : searchParams.get('url')
  if (!src) {
    return new Response('Missing source image URL', { status: 400 })
  }
  const edge = getTrustedEdgeRequest(request, env.CLOUDFLARE_SAAS_EDGE_SECRET)
  if (!validateEdgePartition(searchParams, edge?.hostname)) {
    return new Response('Invalid delivery-edge request', { status: 400 })
  }
  let projectId = edge?.projectId ?? searchParams.get('project') ?? undefined
  if (!projectId && edge?.hostname) {
    projectId = await getProjectIdByCustomHostname(edge.hostname)
  }
  if (!projectId && env.KEENPIX_MODE !== 'cloud') {
    projectId = await getProjectIdByCustomHostname(url.hostname)
  }
  if (!projectId) {
    return new Response('Missing ?project or verified custom domain', {
      status: 400,
    })
  }
  try {
    const result = await optimizeProjectImage({
      accept: request.headers.get('accept') ?? '',
      clientHints: {
        dpr: request.headers.get('sec-ch-dpr') ?? request.headers.get('dpr'),
        viewportWidth:
          request.headers.get('sec-ch-viewport-width') ??
          request.headers.get('viewport-width'),
        width:
          request.headers.get('sec-ch-width') ?? request.headers.get('width'),
      },
      country: (
        request.headers.get('cf-ipcountry') ??
        request.headers.get('x-vercel-ip-country') ??
        ''
      ).toUpperCase(),
      projectId,
      recordActivation: isActivationDelivery(request, env.KEENPIX_APP_URL),
      searchParams,
      src,
      startedAt,
    })
    const isSvg = result.format === 'svg'
    return new Response(
      request.method === 'HEAD' ? null : new Uint8Array(result.body),
      {
        headers: {
          'cache-control': transformCache.cacheControl,
          'accept-ch': 'Sec-CH-DPR, Sec-CH-Width, Sec-CH-Viewport-Width',
          'content-length': String(result.body.byteLength),
          'content-type': getContentType(result.format),
          vary: 'Accept, Sec-CH-DPR, Sec-CH-Width, Sec-CH-Viewport-Width, DPR, Width, Viewport-Width',
          ...(result.contentDpr
            ? { 'content-dpr': String(result.contentDpr) }
            : {}),
          'x-content-type-options': 'nosniff',
          'x-keenpix-cache': result.cached ? 'HIT' : 'MISS',
          ...(edge ? { [EDGE_PROJECT_HEADER]: projectId } : {}),
          ...(isSvg
            ? {
                'content-security-policy':
                  "default-src 'none'; style-src 'unsafe-inline'; sandbox",
              }
            : {}),
        },
      },
    )
  } catch (error) {
    const status = getTransformErrorStatus(error)
    return new Response(getPublicTransformErrorMessage(error), {
      headers: {
        ...(edge ? { [EDGE_PROJECT_HEADER]: projectId } : {}),
        ...(status === 503
          ? { 'cache-control': 'no-store', 'retry-after': '1' }
          : {}),
      },
      status,
    })
  }
}

function decodeSourcePath(pathSource: string) {
  const trimmed = pathSource.replace(LEADING_SLASHES_RE, '')
  try {
    return decodeURIComponent(trimmed)
  } catch {
    return trimmed
  }
}

export const flushTransformAnalytics = analytics.flush

export const shutdownImageMeasurement = measurement.shutdown
