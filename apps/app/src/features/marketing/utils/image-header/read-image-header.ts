const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

// JPEG start-of-frame markers that carry the frame size. C4 (DHT), C8 (JPG
// extension), and CC (DAC) share the range but are not frames.
const JPEG_FRAME_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
])

function readAscii(bytes: Uint8Array, start: number, length: number) {
  return String.fromCharCode(...bytes.subarray(start, start + length))
}

function readJpegHeader(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let offset = 2
  while (offset + 9 <= bytes.length) {
    if (bytes[offset] !== 0xff) {
      return null
    }
    const marker = bytes[offset + 1] ?? 0
    // Fill bytes and parameterless markers (TEM, RSTn) carry no length.
    if (marker === 0xff) {
      offset += 1
      continue
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2
      continue
    }
    if (JPEG_FRAME_MARKERS.has(marker)) {
      return {
        format: 'jpeg' as const,
        height: view.getUint16(offset + 5),
        width: view.getUint16(offset + 7),
      }
    }
    // Start of scan or end of image before a frame header: not a usable file.
    if (marker === 0xda || marker === 0xd9) {
      return null
    }
    offset += 2 + view.getUint16(offset + 2)
  }
  return null
}

function readWebpHeader(bytes: Uint8Array) {
  if (bytes.length < 30) {
    return null
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const chunk = readAscii(bytes, 12, 4)
  // Header fields are little-endian; arithmetic stands in for bit masks.
  const readUint24 = (offset: number) =>
    view.getUint16(offset, true) + (bytes[offset + 2] ?? 0) * 65_536
  if (chunk === 'VP8 ') {
    // 14-bit sizes; the top two bits are the upscaling hint.
    return {
      format: 'webp' as const,
      width: view.getUint16(26, true) % 16_384,
      height: view.getUint16(28, true) % 16_384,
    }
  }
  if (chunk === 'VP8L') {
    // After the 0x2f signature: width-1 and height-1 packed as 14 bits each.
    const packed = view.getUint32(21, true)
    return {
      format: 'webp' as const,
      width: 1 + (packed % 16_384),
      height: 1 + (Math.floor(packed / 16_384) % 16_384),
    }
  }
  if (chunk === 'VP8X') {
    // Bit 1 of the VP8X feature flags indicates animation.
    const animated = Math.floor(view.getUint8(20) / 2) % 2 === 1
    return {
      ...(animated ? { animated: true } : {}),
      format: 'webp' as const,
      width: 1 + readUint24(24),
      height: 1 + readUint24(27),
    }
  }
  return null
}

/**
 * Reads the container format and pixel size from the first bytes of a PNG,
 * JPEG, or WebP file without decoding it. Returns null for anything else or a
 * header it cannot read. Dimensions are as stored, before EXIF orientation.
 */
export function readImageHeader(bytes: Uint8Array, fileSize = bytes.length) {
  if (PNG_SIGNATURE.every((byte, index) => bytes[index] === byte)) {
    if (bytes.length < 24 || readAscii(bytes, 12, 4) !== 'IHDR') {
      return null
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    // APNG requires acTL before the first IDAT. Skip chunk payloads, which
    // may themselves contain those four bytes, and stop before compressed data.
    let animated = false
    let offset = 33
    while (offset + 8 <= bytes.length) {
      const chunk = readAscii(bytes, offset + 4, 4)
      if (chunk === 'acTL' || chunk === 'IDAT') {
        animated = chunk === 'acTL'
        break
      }
      offset += 12 + view.getUint32(offset)
    }
    if (offset + 8 > bytes.length && bytes.length < fileSize) {
      return null
    }
    return {
      ...(animated ? { animated: true } : {}),
      format: 'png' as const,
      width: view.getUint32(16),
      height: view.getUint32(20),
    }
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    return readJpegHeader(bytes)
  }
  if (readAscii(bytes, 0, 4) === 'RIFF' && readAscii(bytes, 8, 4) === 'WEBP') {
    return readWebpHeader(bytes)
  }
  return null
}
