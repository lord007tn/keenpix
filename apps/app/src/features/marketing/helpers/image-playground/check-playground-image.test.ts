import { describe, expect, it } from 'vitest'
import { checkPlaygroundImage } from './check-playground-image'

const MB = 1024 * 1024

describe('checkPlaygroundImage', () => {
  it('accepts a sniffed image within the byte and pixel limits', () => {
    const header = { format: 'jpeg' as const, width: 6000, height: 4000 }
    expect(checkPlaygroundImage(8 * MB, header)).toEqual({ ok: true, header })
  })

  it('rejects files over 15 MB before looking at the header', () => {
    const result = checkPlaygroundImage(15 * MB + 1, null)
    expect(result.ok).toBe(false)
    expect(!result.ok && result.reason).toContain('15.0 MB')
  })

  it('rejects unreadable or unsupported headers', () => {
    expect(checkPlaygroundImage(1000, null).ok).toBe(false)
  })

  it.each([
    [0, 100],
    [12_001, 10],
    [6001, 4000],
  ])('rejects %i×%i without decoding it', (width, height) => {
    expect(
      checkPlaygroundImage(1000, { format: 'png', width, height }).ok,
    ).toBe(false)
  })
})
