// @vitest-environment jsdom

import { afterEach, expect, it, vi } from 'vitest'
import { encodeCanvas } from './encode-canvas'

const settings = { format: 'webp' as const, quality: 70, width: 200 }

function mockCanvas() {
  const pending: { canvas: HTMLCanvasElement; done: BlobCallback }[] = []
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(),
    fillRect: vi.fn(),
    // Only the members the encoder uses.
  } as unknown as null)
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (
    this: HTMLCanvasElement,
    done,
  ) {
    pending.push({ canvas: this, done })
  })
  const source = document.createElement('canvas')
  source.width = 400
  source.height = 300
  return { pending, source }
}

afterEach(() => vi.restoreAllMocks())

it('holds one scratch canvas at a time and releases it', async () => {
  const { pending, source } = mockCanvas()
  const { signal } = new AbortController()
  const first = encodeCanvas(source, settings, signal)
  const second = encodeCanvas(source, { ...settings, quality: 50 }, signal)
  await vi.waitFor(() => expect(pending).toHaveLength(1))
  expect([pending[0]?.canvas.width, pending[0]?.canvas.height]).toEqual([
    200, 150,
  ])

  pending[0]?.done(new Blob(['abc'], { type: 'image/webp' }))
  expect(await first).toMatchObject({
    status: 'ready',
    width: 200,
    height: 150,
  })
  expect([pending[0]?.canvas.width, pending[0]?.canvas.height]).toEqual([0, 0])

  await vi.waitFor(() => expect(pending).toHaveLength(2))
  pending[1]?.done(new Blob(['abc'], { type: 'image/png' }))
  expect(await second).toEqual({ status: 'unsupported' })
})

it('skips an encode that was aborted while it waited', async () => {
  const { pending, source } = mockCanvas()
  const controller = new AbortController()
  const first = encodeCanvas(source, settings, new AbortController().signal)
  const second = encodeCanvas(source, settings, controller.signal)
  await vi.waitFor(() => expect(pending).toHaveLength(1))
  controller.abort()
  pending[0]?.done(null)
  expect(await first).toEqual({ status: 'failed' })
  expect(await second).toBeNull()
  expect(pending).toHaveLength(1)
})

it('reports blocked drawing and keeps encoding afterwards', async () => {
  const { pending, source } = mockCanvas()
  const { signal } = new AbortController()
  vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValueOnce(null)
  expect(await encodeCanvas(source, settings, signal)).toEqual({
    status: 'blocked',
  })
  const next = encodeCanvas(source, settings, signal)
  await vi.waitFor(() => expect(pending).toHaveLength(1))
  pending[0]?.done(null)
  expect(await next).toEqual({ status: 'failed' })
})
