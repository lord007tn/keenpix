export const OUTPUT_FORMATS = [
  { value: 'webp', label: 'WebP' },
  { value: 'jpeg', label: 'JPEG' },
  { value: 'avif', label: 'AVIF' },
] as const

export type OutputFormat = (typeof OUTPUT_FORMATS)[number]['value']

// Encodes run one at a time, so changing settings quickly or comparing two
// encodes never holds more than one full-size scratch canvas.
let previousEncode: Promise<unknown> = Promise.resolve()

// The capped source canvas may already have rounded a fractional row.
export function getEncodedHeight(source: HTMLCanvasElement, width: number) {
  return Math.max(1, Math.round((source.height * width) / source.width))
}

/**
 * Resizes and encodes a canvas with the browser's own encoder. Resolves to null
 * when the signal aborts, without allocating if it was still waiting its turn.
 */
export function encodeCanvas(
  source: HTMLCanvasElement,
  settings: { format: OutputFormat; quality: number; width: number },
  signal: AbortSignal,
) {
  const encode = previousEncode.then(async () => {
    if (signal.aborted) {
      return null
    }
    const { format, quality, width } = settings
    const height = getEncodedHeight(source, width)
    const target = document.createElement('canvas')
    try {
      target.width = width
      target.height = height
      const context = target.getContext('2d')
      if (!context) {
        return { status: 'blocked' as const }
      }
      if (format === 'jpeg') {
        // JPEG has no alpha; flatten transparency onto white like most encoders.
        context.fillStyle = '#ffffff'
        context.fillRect(0, 0, width, height)
      }
      context.imageSmoothingQuality = 'high'
      context.drawImage(source, 0, 0, width, height)
      const blob = await new Promise<Blob | null>((resolve) =>
        target.toBlob(resolve, `image/${format}`, quality / 100),
      )
      if (signal.aborted) {
        return null
      }
      if (!blob) {
        return { status: 'failed' as const }
      }
      // Browsers silently fall back to PNG for formats they cannot encode.
      if (blob.type !== `image/${format}`) {
        return { status: 'unsupported' as const }
      }
      return { status: 'ready' as const, blob, width, height }
    } finally {
      // Releases the backing store right away instead of waiting for GC.
      target.width = 0
      target.height = 0
    }
  })
  previousEncode = encode.catch(() => null)
  return encode
}
