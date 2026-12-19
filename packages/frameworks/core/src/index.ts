export type KeenpixFormat =
  | 'auto'
  | 'avif'
  | 'gif'
  | 'heif'
  | 'jpeg'
  | 'png'
  | 'svg'
  | 'tiff'
  | 'webp'

export type KeenpixFit = 'contain' | 'cover' | 'fill' | 'inside' | 'outside'

export interface KeenpixConfig {
  baseUrl: string
  projectId?: string
  projectInPath?: boolean
  sourceMode?: 'path' | 'query'
}

export interface KeenpixTransform {
  animated?: boolean
  background?: string
  blur?: number
  dpr?: number | 'auto'
  enlarge?: boolean
  fit?: KeenpixFit
  flatten?: boolean
  flip?: boolean
  flop?: boolean
  format?: KeenpixFormat
  grayscale?: boolean
  height?: number
  position?: string
  quality?: number
  rotate?: number
  sharpen?: number | true
  width?: number | 'auto'
}

export interface KeenpixLoaderInput {
  format?: KeenpixFormat
  quality?: number
  src: string
  width: number
}

export interface KeenpixImageInput
  extends Omit<KeenpixTransform, 'height' | 'width'> {
  alt: string
  height?: number
  sizes?: string
  src: string
  width?: number
  widths?: number[]
}

const TRANSFORM_PARAMS = {
  animated: 'animated',
  background: 'background',
  blur: 'blur',
  dpr: 'dpr',
  enlarge: 'enlarge',
  fit: 'fit',
  flatten: 'flatten',
  flip: 'flip',
  flop: 'flop',
  format: 'fmt',
  grayscale: 'grayscale',
  height: 'h',
  position: 'position',
  quality: 'q',
  rotate: 'rotate',
  sharpen: 'sharpen',
  width: 'w',
} as const

const TRAILING_SLASHES = /\/+$/
const LEADING_SLASHES = /^\/+/
const MANAGED_DELIVERY_ORIGIN = 'https://cdn.keenpix.com'

export function createManagedKeenpixConfig(projectId: string) {
  return {
    baseUrl: MANAGED_DELIVERY_ORIGIN,
    projectId,
    projectInPath: true,
  } satisfies KeenpixConfig
}

function setTransformParams(
  searchParams: URLSearchParams,
  transform: KeenpixTransform,
) {
  for (const [key, param] of Object.entries(TRANSFORM_PARAMS)) {
    const value = transform[key as keyof KeenpixTransform]
    if (value === undefined || value === false) {
      continue
    }
    searchParams.set(param, value === true ? '1' : String(value))
  }
}

export function buildImageUrl(
  config: KeenpixConfig,
  src: string,
  transform: KeenpixTransform = {},
) {
  const configuredBaseUrl = config.baseUrl.replace(TRAILING_SLASHES, '')
  const configuredHostname = new URL(configuredBaseUrl).hostname.toLowerCase()
  if (['keenpix.com', 'www.keenpix.com'].includes(configuredHostname)) {
    throw new Error(
      'Managed Keenpix delivery requires createManagedKeenpixConfig(projectId).',
    )
  }
  const managedFirstParty = configuredHostname === 'cdn.keenpix.com'
  const baseUrl = managedFirstParty
    ? MANAGED_DELIVERY_ORIGIN
    : configuredBaseUrl
  const projectPath =
    (managedFirstParty || config.projectInPath) && config.projectId
      ? `/p/${encodeURIComponent(config.projectId)}`
      : ''
  const sourceMode = config.sourceMode ?? 'path'
  const sourcePath =
    sourceMode === 'path'
      ? `/${encodeURIComponent(src.replace(LEADING_SLASHES, ''))}`
      : ''
  const url = new URL(`${baseUrl}${projectPath}/img${sourcePath}`)

  if (sourceMode === 'query') {
    url.searchParams.set('url', src)
  }
  if (config.projectId && !(managedFirstParty || config.projectInPath)) {
    url.searchParams.set('project', config.projectId)
  }

  setTransformParams(url.searchParams, transform)
  return url.toString()
}

export function buildSrcSet(
  config: KeenpixConfig,
  src: string,
  widths: number[],
  transform: Omit<KeenpixTransform, 'width'> = {},
) {
  return [...new Set(widths)]
    .filter((width) => Number.isInteger(width) && width > 0)
    .sort((a, b) => a - b)
    .map(
      (width) =>
        `${buildImageUrl(config, src, { ...transform, width })} ${width}w`,
    )
    .join(', ')
}

export function createKeenpixLoader(config: KeenpixConfig) {
  return ({ format, quality, src, width }: KeenpixLoaderInput) =>
    buildImageUrl(config, src, { format, quality, width })
}

export function createKeenpix(config: KeenpixConfig) {
  return {
    loader: createKeenpixLoader(config),
    srcSet: (
      src: string,
      widths: number[],
      transform?: Omit<KeenpixTransform, 'width'>,
    ) => buildSrcSet(config, src, widths, transform),
    url: (src: string, transform?: KeenpixTransform) =>
      buildImageUrl(config, src, transform),
  }
}

export function createImageAttributes(
  config: KeenpixConfig,
  input: KeenpixImageInput,
) {
  const { alt, height, sizes, src, width, widths, ...transform } = input
  const resolvedWidth = width ?? widths?.at(-1)

  return {
    alt,
    height,
    sizes,
    src: buildImageUrl(config, src, {
      ...transform,
      height,
      width: resolvedWidth,
    }),
    srcSet: widths?.length
      ? [...new Set(widths)]
          .filter(
            (candidateWidth) =>
              Number.isInteger(candidateWidth) && candidateWidth > 0,
          )
          .sort((a, b) => a - b)
          .map((candidateWidth) => {
            const candidateHeight =
              height && resolvedWidth
                ? Math.round((candidateWidth * height) / resolvedWidth)
                : height
            return `${buildImageUrl(config, src, {
              ...transform,
              height: candidateHeight,
              width: candidateWidth,
            })} ${candidateWidth}w`
          })
          .join(', ')
      : undefined,
    width,
  }
}

const responsivePresets = {
  hero: {
    slot: 1600,
    widths: [320, 480, 640, 768, 960, 1280, 1600, 1920, 2560, 3200],
  },
  card: { slot: 480, widths: [160, 240, 320, 384, 480, 640, 768, 960] },
  thumbnail: { slot: 128, widths: [48, 64, 96, 128, 192, 256] },
}

export interface ResponsiveImageInput {
  alt: string
  /** Original oriented dimensions. Used for layout and to avoid upscaling. */
  height: number
  /** Set this to the project's maximum delivery width, when configured. */
  maxWidth?: number
  preset: keyof typeof responsivePresets
  /** Only for a known above-the-fold image. Also returns a matching preload. */
  priority?: boolean
  quality?: number
  sizes?: string
  src: string
  width: number
}

/** Prepare native HTML attributes. Each width is already in physical pixels. */
export function createResponsiveImage(
  config: KeenpixConfig,
  input: ResponsiveImageInput,
) {
  const preset = responsivePresets[input.preset]
  if (!(preset && input.src.trim())) {
    throw new TypeError('Provide an image source and a supported preset.')
  }
  const { width, height, quality, maxWidth = 5000 } = input
  if (
    ![width, height, maxWidth].every((n) => Number.isSafeInteger(n) && n > 0)
  ) {
    throw new RangeError(
      'Image dimensions and maximum width must be positive integers.',
    )
  }
  if (
    quality !== undefined &&
    !(Number.isInteger(quality) && quality >= 30 && quality <= 100)
  ) {
    throw new RangeError('Quality must be an integer between 30 and 100.')
  }
  const limit = Math.min(width, maxWidth, preset.slot * 2)
  const slot = Math.min(preset.slot, limit)
  const widths = preset.widths.filter((candidate) => candidate < limit)
  widths.push(limit)
  const sizes = input.sizes?.trim() || `(max-width: ${slot}px) 100vw, ${slot}px`
  // Browser selection already accounts for DPR. Leave quality and format at
  // the project defaults unless a caller deliberately overrides quality.
  const transform = { dpr: 1, quality }
  const src = buildImageUrl(config, input.src, { ...transform, width: slot })
  const srcset = buildSrcSet(config, input.src, widths, transform)
  return {
    img: {
      alt: input.alt,
      width: slot,
      height: Math.max(1, Math.round(slot * (height / width))),
      src,
      sizes,
      srcset,
      loading: input.priority ? ('eager' as const) : ('lazy' as const),
      fetchpriority: input.priority ? ('high' as const) : ('auto' as const),
    },
    preload: input.priority
      ? {
          rel: 'preload',
          as: 'image',
          href: src,
          imagesrcset: srcset,
          imagesizes: sizes,
        }
      : undefined,
  }
}

export function canonicalSignaturePayload(
  src: string,
  searchParams: URLSearchParams,
) {
  const pairs: string[] = []
  for (const [key, value] of searchParams.entries()) {
    if (key !== 'sig') {
      pairs.push(`${key}=${value}`)
    }
  }
  pairs.sort()
  return `${src}\n${pairs.join('&')}`
}
