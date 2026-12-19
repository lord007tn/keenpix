// @vitest-environment jsdom

import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import { OwnImagePlayground } from './own-image-playground'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('server-renders a local-only picker with no invented result', () => {
  const html = renderToStaticMarkup(createElement(OwnImagePlayground))
  expect(html).toContain('id="try-your-image"')
  expect(html).toContain('type="file"')
  expect(html).toContain('accept="image/jpeg,image/png,image/webp"')
  expect(html).toContain('No upload, no account, nothing')
  expect(html).toContain('href="#demo"')
  expect(html).toContain('href="/image-audit"')
  expect(html).toContain('href="/signup"')
  expect(html).not.toContain('fewer bytes')
  expect(html).not.toContain('Download')
})

it('closes a decode that finishes after navigation without drawing it', async () => {
  let finishDecode: ((bitmap: ImageBitmap) => void) | undefined
  const decode = new Promise<ImageBitmap>((resolve) => {
    finishDecode = resolve
  })
  const close = vi.fn()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(() => decode),
  )
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockReturnValue(undefined)
  const draw = vi
    .spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockReturnValue(null)
  const container = document.createElement('div')
  const root = createRoot(container)
  act(() => root.render(createElement(OwnImagePlayground)))
  const input = container.querySelector('input')
  if (!input) {
    throw new Error('Missing file picker')
  }
  const header = Uint8Array.of(0xff, 0xd8, 0xff, 0xc0, 0, 7, 8, 0, 10, 0, 10)
  const file = {
    size: header.length,
    slice: () => ({ arrayBuffer: async () => header.buffer }),
  }
  Object.defineProperty(input, 'files', { value: [file] })
  await act(() => {
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
  act(() => root.unmount())
  expect(createImageBitmap).toHaveBeenCalledWith(file)
  finishDecode?.({ close, width: 10, height: 10 })
  await decode
  expect(close).toHaveBeenCalledOnce()
  expect(draw).not.toHaveBeenCalled()
})
