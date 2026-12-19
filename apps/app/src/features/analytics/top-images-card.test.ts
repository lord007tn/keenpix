// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { TopImagesCard } from './top-images-card'

const image = {
  sourceHost: 'shop.example',
  label: '/item.jpg',
  requests: 4,
  bytes: 0,
}
const props = {
  failureStatus: '502',
  images: [image, { ...image, sourceHost: 'cdn.example', requests: 2 }],
  imagesByBytes: [{ ...image, label: '/banner.jpg', requests: 1, bytes: 2048 }],
  onMetricChange: vi.fn(),
  topMetric: 'bytes',
  totalRequests: 12,
  windowDescription: 'last 7 days',
} as const

it('starts investigations by request count and qualifies the scope of the list', () => {
  const html = renderToStaticMarkup(createElement(TopImagesCard, props))
  expect(html).toContain('Affected images · HTTP 502')
  expect(html).toContain('6 of 12 matching requests shown')
  expect(html).toContain('shop.example/')
  expect(html).toContain('cdn.example/')
  expect(html).toContain('watermark')
  expect(html).toContain('Verify the fix')
  expect(html).not.toContain('banner.jpg')
  const ordinary = renderToStaticMarkup(
    createElement(TopImagesCard, { ...props, failureStatus: undefined }),
  )
  expect(ordinary).toContain('banner.jpg')
  expect(ordinary).not.toContain('Copy')
  expect(ordinary).not.toContain('Verify the fix')
})

it('withholds advice for an empty window or an unclassified status', () => {
  const empty = renderToStaticMarkup(
    createElement(TopImagesCard, {
      ...props,
      images: [],
      imagesByBytes: [],
      totalRequests: 0,
    }),
  )
  expect(empty).toContain('No matching requests')
  expect(empty).not.toContain('Copy')
  expect(empty).not.toContain('Verify the fix')
  const unknown = renderToStaticMarkup(
    createElement(TopImagesCard, { ...props, failureStatus: '418' }),
  )
  expect(unknown).toContain('HTTP 418')
  expect(unknown).not.toContain('Verify the fix')
})

it('copies only complete host/path pairs and reports clipboard failure', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const writeText = vi
    .fn()
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error('blocked'))
  const container = document.createElement('div')
  const root = createRoot(container)
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  })
  try {
    await act(async () =>
      root.render(
        createElement(TopImagesCard, {
          ...props,
          images: [
            ...props.images,
            { ...image, sourceHost: '', label: '/logo.svg' },
            {
              ...image,
              sourceHost: '',
              label: 'https://private@shop.example/file',
            },
            { ...image, label: '/file?private=value' },
            { ...image, label: '/file#private' },
            { ...image, label: '/item\nprivate' },
            { ...image, sourceHost: 'private@shop.example' },
          ],
        }),
      ),
    )
    expect(container.textContent).toContain('Unknown host · /logo.svg')
    expect(container.textContent).not.toContain('private')
    const button = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent === 'Copy 2 paths',
    )
    expect(button).toBeDefined()
    await act(async () => button?.click())
    expect(writeText).toHaveBeenCalledWith(
      'shop.example/item.jpg\ncdn.example/item.jpg',
    )
    expect(container.textContent).toContain('Copied.')
    await act(async () => button?.click())
    expect(container.textContent).toContain('Copy blocked')
    expect(container.textContent).not.toContain('Copied.')
  } finally {
    await act(async () => root.unmount())
    Reflect.deleteProperty(navigator, 'clipboard')
    vi.unstubAllGlobals()
  }
})
