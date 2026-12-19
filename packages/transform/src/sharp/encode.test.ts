import sharp from 'sharp'
import { expect, it } from 'vitest'
import { parseTransformParams } from '../params'
import { transformImage } from './index'

it('passes the runtime effort to AVIF without changing quality or other encoders', async () => {
  const raw = Buffer.from(
    Array.from(
      { length: 96 * 96 * 3 },
      (_, i) => (i * 13 + Math.floor(i / 73)) % 256,
    ),
  )
  const input = await sharp(raw, {
    raw: { width: 96, height: 96, channels: 3 },
  })
    .png()
    .toBuffer()
  const defaults = {
    autoFormat: false,
    defaultDpr: 1,
    defaultFit: 'cover',
    defaultQuality: 75,
    maxWidth: null,
  } as const
  const limits = { maxDimension: 4096, maxInputPixels: 1_000_000 }
  const avif = parseTransformParams(
    new URLSearchParams('fmt=avif&q=68'),
    '',
    defaults,
  )
  for (const avifEffort of [undefined, 0, 1, 2, 3]) {
    const result = await transformImage(input, avif, { ...limits, avifEffort })
    const expected = await sharp(input)
      .avif({ quality: 68, effort: avifEffort ?? 3 })
      .toBuffer()
    expect(result.data.equals(expected)).toBe(true)
  }
  const webp = parseTransformParams(
    new URLSearchParams('fmt=webp&q=66'),
    '',
    defaults,
  )
  const result = await transformImage(input, webp, { ...limits, avifEffort: 0 })
  expect(
    result.data.equals(await sharp(input).webp({ quality: 66 }).toBuffer()),
  ).toBe(true)
})
