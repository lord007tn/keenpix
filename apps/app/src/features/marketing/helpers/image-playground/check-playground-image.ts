import type { readImageHeader } from '../../utils/image-header/read-image-header'

const PLAYGROUND_MAX_BYTES = 15 * 1024 * 1024
// 24 MP decodes to roughly 96 MB of RGBA.
const PLAYGROUND_MAX_PIXELS = 24_000_000
const PLAYGROUND_MAX_SIDE = 12_000
// Enough to reach the JPEG frame header past large EXIF, ICC, or XMP blocks.
export const PLAYGROUND_HEADER_BYTES = 512 * 1024

/**
 * Decides whether a local file is safe to decode in the playground, from its
 * byte size and sniffed header. The header comes from the bytes, not the
 * file's claimed MIME type or extension.
 */
export function checkPlaygroundImage(
  size: number,
  header: ReturnType<typeof readImageHeader>,
) {
  if (size > PLAYGROUND_MAX_BYTES) {
    return {
      ok: false as const,
      reason: `That file is ${(size / 1024 / 1024).toFixed(1)} MB. The browser playground accepts up to 15 MB.`,
    }
  }
  if (!header) {
    return {
      ok: false as const,
      reason:
        'Use a JPEG, PNG, or WebP file. Other formats, or files whose header cannot be read, are not decoded here.',
    }
  }
  if ('animated' in header && header.animated) {
    return {
      ok: false as const,
      reason:
        'Choose a still image. Animated WebP and PNG files change frames while the encodes show a single frame.',
    }
  }
  if (header.width < 1 || header.height < 1) {
    return {
      ok: false as const,
      reason: 'That image reports no pixel size, so it was not decoded.',
    }
  }
  if (
    header.width > PLAYGROUND_MAX_SIDE ||
    header.height > PLAYGROUND_MAX_SIDE ||
    header.width * header.height > PLAYGROUND_MAX_PIXELS
  ) {
    return {
      ok: false as const,
      reason: `That image is ${header.width}×${header.height}. The browser playground decodes up to 24 megapixels and 12,000 px per side, so it was not opened.`,
    }
  }
  return { ok: true as const, header }
}
