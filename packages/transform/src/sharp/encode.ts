import type sharp from 'sharp'
import type { TransformOptions } from '../types'

export function encodeFormat(
  pipeline: sharp.Sharp,
  opts: TransformOptions,
  avifEffort = 3,
) {
  switch (opts.format) {
    case 'avif':
      return pipeline.avif({ quality: opts.quality, effort: avifEffort })
    case 'gif':
      return pipeline.gif()
    case 'heif':
      return pipeline.heif({ quality: opts.quality, compression: 'av1' })
    case 'png':
      return pipeline.png()
    case 'tiff':
      return pipeline.tiff({ quality: opts.quality })
    case 'webp':
      return pipeline.webp({ quality: opts.quality })
    case 'svg':
      throw new Error('SVG output bypasses Sharp')
    default:
      return pipeline.jpeg({ quality: opts.quality, progressive: true })
  }
}
