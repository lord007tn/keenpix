// @vitest-environment jsdom

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { OwnImagePlayground } from './own-image-playground'

// A 2000×1000 JPEG header; the decode itself is stubbed.
const HEADER = Uint8Array.of(
  0xff,
  0xd8,
  0xff,
  0xc0,
  0,
  7,
  8,
  0x03,
  0xe8,
  0x07,
  0xd0,
)

let root: Root
let container: HTMLDivElement
let disconnect: ReturnType<typeof vi.fn<() => void>>
let live: Set<string>
let encodedType: (type: string) => string

function getButton(label: string) {
  const button = [...container.querySelectorAll('button')].find(
    (item) => item.textContent === label,
  )
  if (!button) {
    throw new Error(`Missing button ${label}`)
  }
  return button
}

function getSlider(label: string) {
  const slider = [...container.querySelectorAll('label')]
    .find((item) => item.textContent?.startsWith(label))
    ?.querySelector('input')
  if (!slider) {
    throw new Error(`Missing slider ${label}`)
  }
  return slider
}

function setSlider(label: string, value: number) {
  const slider = getSlider(label)
  act(() => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    )?.set?.call(slider, String(value))
    slider.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function listPaneImages() {
  return [
    ...container.querySelectorAll<HTMLImageElement>(
      '[data-inspector-pane] img',
    ),
  ]
}

function firePointer(
  element: Element | null | undefined,
  type: string,
  clientX: number,
  clientY: number,
  pointerId = 1,
) {
  const event = new MouseEvent(type, {
    bubbles: true,
    buttons: 1,
    clientX,
    clientY,
  })
  Object.assign(event, { isPrimary: pointerId === 1, pointerId })
  act(() => {
    element?.dispatchEvent(event)
  })
}

async function settle() {
  await act(() => vi.advanceTimersByTimeAsync(500))
}

async function openImage(header = HEADER) {
  const input = container.querySelector('input[type="file"]')
  const file = {
    name: 'photo.jpg',
    size: 204_800,
    slice: () => ({ arrayBuffer: async () => header.buffer }),
  }
  Object.defineProperty(input, 'files', { configurable: true, value: [file] })
  await act(async () => {
    input?.dispatchEvent(new Event('change', { bubbles: true }))
    await vi.advanceTimersByTimeAsync(0)
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(async () => ({ close: vi.fn(), height: 1000, width: 2000 })),
  )
  disconnect = vi.fn<() => void>()
  const stop = disconnect
  vi.stubGlobal(
    'ResizeObserver',
    class {
      disconnect = stop
      report: ResizeObserverCallback
      constructor(report: ResizeObserverCallback) {
        this.report = report
      }
      observe() {
        this.report(
          [{ contentRect: { height: 300, width: 400 } } as ResizeObserverEntry],
          this,
        )
      }
      unobserve() {
        // Not used by the inspector.
      }
    },
  )
  live = new Set()
  let count = 0
  URL.createObjectURL = vi.fn(() => {
    count += 1
    live.add(`blob:${count}`)
    return `blob:${count}`
  })
  URL.revokeObjectURL = vi.fn((url) => {
    live.delete(url)
  })
  HTMLElement.prototype.setPointerCapture = vi.fn()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(),
    fillRect: vi.fn(),
  } as unknown as null)
  encodedType = (type) => type
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(
    (done, type = 'image/png', quality = 0.5) => {
      // Bytes follow quality, so each encode has its own checkable size.
      done(
        new Blob([new Uint8Array(Math.round(quality * 102_400))], {
          type: encodedType(type),
        }),
      )
    },
  )
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  act(() => root.render(createElement(OwnImagePlayground)))
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('magnifies both files at one shared position', async () => {
  expect(container.textContent).not.toContain('Inspect the fine detail')
  await openImage()
  expect(container.textContent).toContain('Inspect the fine detail')
  await settle()

  const images = listPaneImages()
  expect(images).toHaveLength(2)
  expect(new Set(images.map((image) => image.src)).size).toBe(2)
  // 960×480 encode at 200% in a 400×300 pane.
  for (const image of images) {
    expect(image.style.width).toBe('1920px')
    expect(image.style.height).toBe('960px')
    expect(image.style.left).toBe('-760px')
    expect(image.style.top).toBe('-330px')
  }

  act(() => getButton('400%').click())
  expect(getButton('400%').getAttribute('aria-pressed')).toBe('true')
  expect(listPaneImages().map((image) => image.style.left)).toEqual([
    '-1720px',
    '-1720px',
  ])
})

it('explains why an animated WebP cannot be compared before decoding', async () => {
  const header = new Uint8Array(30)
  header.set(new TextEncoder().encode('RIFF....WEBPVP8X'))
  header[20] = 2
  await openImage(header)
  expect(container.textContent).toContain('Choose a still image')
  expect(createImageBitmap).not.toHaveBeenCalled()
  expect(live.size).toBe(0)
})

it('uses the rounded source canvas height before and after encoding', async () => {
  vi.stubGlobal('createImageBitmap', async () => ({
    close: vi.fn(),
    height: 1001,
    width: 2000,
  }))
  await openImage()
  act(() => getButton('100%').click())
  expect(listPaneImages()[0]?.style.height).toBe('481px')
  await settle()
  expect(listPaneImages().map((image) => image.style.height)).toEqual([
    '481px',
    '481px',
  ])
})

it('reaches both edges with integer slider ticks at high zoom', async () => {
  vi.stubGlobal('createImageBitmap', async () => ({
    close: vi.fn(),
    height: 1028,
    width: 960,
  }))
  await openImage()
  await settle()
  act(() => getButton('800%').click())
  const slider = getSlider('Vertical position')
  const travel = 1028 * 8 - 300
  expect(slider.step).toBe('1')
  expect(Number.isInteger(Number(slider.max))).toBe(true)
  expect(travel / Number(slider.max)).toBeLessThanOrEqual(300 / 4)
  setSlider('Vertical position', Number(slider.max))
  expect(listPaneImages()[0]?.style.top).toBe(`-${travel}px`)
  setSlider('Vertical position', 0)
  expect(listPaneImages()[0]?.style.top).toBe('0px')
})

it('moves every pane from a slider, a drag, or the overview', async () => {
  await openImage()
  await settle()
  const lefts = () => listPaneImages().map((image) => image.style.left)

  setSlider('Horizontal position', 0)
  expect(lefts()).toEqual(['0px', '0px'])
  expect(getSlider('Horizontal position').getAttribute('aria-valuetext')).toBe(
    '0%',
  )

  const pane = container.querySelector('[data-inspector-pane="Encode A"]')
  firePointer(pane, 'pointerdown', 200, 100)
  firePointer(pane, 'pointerdown', 10, 10, 2)
  firePointer(pane, 'pointerup', 10, 10, 2)
  firePointer(pane, 'pointercancel', 10, 10, 3)
  firePointer(pane, 'pointermove', 150, 100)
  expect(lefts()).toEqual(['-50px', '-50px'])
  firePointer(pane, 'pointerup', 150, 100)
  firePointer(pane, 'pointermove', 0, 0)
  expect(lefts()).toEqual(['-50px', '-50px'])

  const overview = container.querySelector('[data-inspector-overview]')
  if (!overview) {
    throw new Error('Missing overview')
  }
  overview.getBoundingClientRect = () => new DOMRect(0, 0, 100, 50)
  firePointer(overview, 'pointerdown', 100, 50)
  expect(lefts()).toEqual(['-1520px', '-1520px'])
})

it('disables the position sliders when the whole image fits', async () => {
  await openImage()
  await settle()
  act(() => getButton('320').click())
  act(() => getButton('100%').click())
  await settle()
  expect(getSlider('Horizontal position').disabled).toBe(true)
  expect(getSlider('Vertical position').disabled).toBe(true)
  expect(listPaneImages()[0]?.style.left).toBe('40px')
})

it('compares a second encode using its own bytes', async () => {
  await openImage()
  await settle()
  act(() => getButton('Compare a second encode').click())
  expect(getButton('Remove encode B').getAttribute('aria-expanded')).toBe(
    'true',
  )
  expect(container.textContent).toContain('Encoding B…')
  await settle()
  expect(listPaneImages()).toHaveLength(3)
  expect(container.textContent).toContain('WEBP q50 · 50.0 KB')
  expect(container.textContent).toContain(
    'Encode B is 20.0 KB (28.6%) smaller than encode A.',
  )

  setSlider('Encode B quality', 90)
  await settle()
  expect(container.textContent).toContain(
    'Encode B is 20.0 KB (28.6%) larger than encode A.',
  )
  setSlider('Encode B quality', 70)
  await settle()
  expect(container.textContent).toContain(
    'Encodes A and B are both 71,680 bytes.',
  )
  // Source, encode A, and only the newest encode B.
  expect(live.size).toBe(3)

  act(() => getButton('Remove encode B').click())
  expect(listPaneImages()).toHaveLength(2)
  expect(live.size).toBe(2)
})

it('explains an encode B the browser cannot produce', async () => {
  await openImage()
  await settle()
  encodedType = () => 'image/png'
  act(() => getButton('Compare a second encode').click())
  await settle()
  expect(container.textContent).toContain(
    "This browser can't encode WEBP locally. Choose another format for encode B.",
  )
  expect(listPaneImages()).toHaveLength(2)
})

it('releases every file and observer when the page goes away', async () => {
  await openImage()
  await settle()
  act(() => getButton('Compare a second encode').click())
  await settle()
  expect(live.size).toBe(3)
  act(() => root.render(null))
  expect(live.size).toBe(0)
  expect(disconnect).toHaveBeenCalledOnce()
})
