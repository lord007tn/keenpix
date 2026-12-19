import { describe, expect, it } from 'vitest'
import { readImageHeader } from './read-image-header'

function png(width: number, height: number) {
  const bytes = new Uint8Array(33)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])
  bytes.set(
    [...'IHDR'].map((char) => char.charCodeAt(0)),
    12,
  )
  const view = new DataView(bytes.buffer)
  view.setUint32(16, width)
  view.setUint32(20, height)
  return bytes
}

function riff(chunk: string, payload: number[]) {
  const bytes = new Uint8Array(40)
  bytes.set(
    [...'RIFF'].map((char) => char.charCodeAt(0)),
    0,
  )
  bytes.set(
    [...'WEBP'].map((char) => char.charCodeAt(0)),
    8,
  )
  bytes.set(
    [...chunk].map((char) => char.charCodeAt(0)),
    12,
  )
  bytes.set(payload, 20)
  return bytes
}

describe('readImageHeader', () => {
  it('reads PNG dimensions from IHDR', () => {
    expect(readImageHeader(png(1200, 630))).toEqual({
      format: 'png',
      width: 1200,
      height: 630,
    })
  })

  it('walks past APP segments to the JPEG frame header', () => {
    const bytes = new Uint8Array([
      0xff, 0xd8,
      // APP1 with a 6-byte body
      0xff, 0xe1, 0x00, 0x08, 1, 2, 3, 4, 5, 6,
      // SOF2 (progressive): length, precision, height 3000, width 4000
      0xff, 0xc2, 0x00, 0x11, 0x08, 0x0b, 0xb8, 0x0f, 0xa0, 0x03,
    ])
    expect(readImageHeader(bytes)).toEqual({
      format: 'jpeg',
      width: 4000,
      height: 3000,
    })
  })

  it('does not mistake a DHT segment for a JPEG frame', () => {
    const bytes = new Uint8Array([
      0xff, 0xd8, 0xff, 0xc4, 0x00, 0x04, 0, 0, 0xff, 0xda, 0, 0, 0, 0,
    ])
    expect(readImageHeader(bytes)).toBeNull()
  })

  it('reads lossy, lossless, and extended WebP headers', () => {
    // VP8: frame tag and start code, then 14-bit width/height at 26/28.
    expect(
      readImageHeader(
        riff('VP8 ', [0, 0, 0, 0x9d, 0x01, 0x2a, 0x80, 0x02, 0x68, 0x01]),
      ),
    ).toEqual({ format: 'webp', width: 640, height: 360 })
    // VP8L: signature 0x2f, then (width-1) + (height-1) * 2^14, little-endian.
    expect(
      readImageHeader(riff('VP8L', [0x2f, 0x7f, 0xc2, 0x59, 0x00])),
    ).toEqual({ format: 'webp', width: 640, height: 360 })
    // VP8X: 24-bit (width-1) at 24 and (height-1) at 27.
    expect(
      readImageHeader(riff('VP8X', [0, 0, 0, 0, 0x9f, 0x0f, 0, 0x37, 0x0a, 0])),
    ).toEqual({ format: 'webp', width: 4000, height: 2616 })
  })

  it('detects VP8X animation and APNG before the first image data chunk', () => {
    expect(readImageHeader(riff('VP8X', [0x12]))).toMatchObject({
      animated: true,
    })
    const bytes = new Uint8Array(65)
    bytes.set(png(10, 10))
    bytes.set(new TextEncoder().encode('tEXt'), 37)
    bytes.set(new TextEncoder().encode('acTL'), 49)
    expect(readImageHeader(bytes)).toMatchObject({ animated: true })
    bytes.set(new TextEncoder().encode('IDAT'), 37)
    expect(readImageHeader(bytes)).not.toHaveProperty('animated', true)
  })

  it('rejects other formats and truncated headers', () => {
    expect(
      readImageHeader(new TextEncoder().encode('GIF89a\u0001\u0000')),
    ).toBeNull()
    expect(readImageHeader(new TextEncoder().encode('<svg></svg>'))).toBeNull()
    expect(readImageHeader(png(10, 10).subarray(0, 20))).toBeNull()
    expect(readImageHeader(new Uint8Array([0xff, 0xd8, 0xff]))).toBeNull()
    expect(readImageHeader(new Uint8Array())).toBeNull()
  })
})
