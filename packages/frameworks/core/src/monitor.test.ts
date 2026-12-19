import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type ImageMonitorReport, startImageMonitor } from './monitor'

const PRIVATE_URL = 'https://images.example.com/users/jane/hero.jpg?sig=secret'
const PRIVATE_TEXT = /example|jane|secret|https?:/i

class FakeImage extends EventTarget {
  attributes: Record<string, string> = {}
  baseURI = 'https://shop.example.com/account/jane'
  clientHeight = 200
  clientWidth = 400
  complete = false
  currentSrc = PRIVATE_URL
  localName = 'img'
  matching = true
  naturalHeight = 400
  naturalWidth = 800
  objectFit = 'fill'
  parentElement: unknown = null
  src = PRIVATE_URL
  srcset = ''
  decode = () => Promise.resolve()
  getAttribute = (name: string) => this.attributes[name] ?? null
  matches = () => this.matching
}

class FakeTarget extends EventTarget {
  images: FakeImage[] = []
  listenerCount = 0
  visibilityState = 'visible'
  contains = () => true
  querySelectorAll = () => this.images

  override addEventListener(
    ...args: Parameters<EventTarget['addEventListener']>
  ) {
    this.listenerCount++
    super.addEventListener(...args)
  }

  override removeEventListener(
    ...args: Parameters<EventTarget['removeEventListener']>
  ) {
    this.listenerCount--
    super.removeEventListener(...args)
  }
}

class FakeObserver {
  static instances: FakeObserver[] = []
  static supportedEntryTypes = ['largest-contentful-paint', 'layout-shift']
  connected = true
  records: unknown[] = []

  readonly callback

  constructor(callback: (list: { getEntries: () => unknown[] }) => void) {
    this.callback = callback
    FakeObserver.instances.push(this)
  }

  disconnect() {
    this.connected = false
  }

  observe = vi.fn()
  takeRecords = () => this.records
}

let page: FakeTarget
let view: FakeTarget
let reports: ImageMonitorReport[]
let resources: Record<string, number | string>[]
let navigation: { activationStart: number; responseStart: number }

function dispatchImage(image: FakeImage, type: string) {
  const event = new Event(type)
  Object.defineProperty(event, 'target', { value: image })
  page.dispatchEvent(event)
}

function start(options = {}) {
  return startImageMonitor({
    onReport: (report) => reports.push(report),
    ...options,
  })
}

const settle = () => new Promise((resolve) => setTimeout(resolve))

beforeEach(() => {
  page = new FakeTarget()
  view = Object.assign(new FakeTarget(), { devicePixelRatio: 1 })
  reports = []
  resources = []
  navigation = { activationStart: 100, responseStart: 200 }
  FakeObserver.instances = []
  vi.stubGlobal('document', page)
  vi.stubGlobal('window', view)
  vi.stubGlobal('HTMLImageElement', FakeImage)
  vi.stubGlobal('PerformanceObserver', FakeObserver)
  vi.stubGlobal('getComputedStyle', (image: FakeImage) => image)
  vi.stubGlobal('performance', {
    getEntriesByName: (name: string) =>
      resources.filter((entry) => entry.name === name),
    getEntriesByType: () => [navigation],
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('startImageMonitor', () => {
  it('does nothing during server rendering', () => {
    vi.unstubAllGlobals()
    const stop = start()
    expect(() => stop()).not.toThrow()
    expect(reports).toEqual([])
  })

  it('reports measured loads without URLs', async () => {
    const image = new FakeImage()
    image.attributes = {
      alt: 'Jane Doe',
      'data-keenpix-label': 'hero',
      loading: 'lazy',
    }
    resources = [
      { duration: 42, encodedBodySize: 1234, name: PRIVATE_URL, startTime: 5 },
    ]
    start()
    dispatchImage(image, 'load')
    await settle()

    expect(reports).toEqual([
      {
        devicePixelRatio: 1,
        durationMs: 42,
        encodedBytes: 1234,
        imageId: 1,
        label: 'hero',
        lazy: true,
        neededWidth: 400,
        oversized: true,
        renderedHeight: 200,
        renderedWidth: 400,
        requestedWidth: 800,
        selection: {
          candidateCount: 0,
          density: null,
          source: 'src',
          width: null,
        },
        smallestSufficientWidth: null,
        type: 'load',
      },
    ])
    expect(JSON.stringify(reports)).not.toMatch(PRIVATE_TEXT)
  })

  it('drops labels that could hold a path or free text', async () => {
    start()
    for (const label of ['/users/jane', 'Jane Doe', 'a'.repeat(65)]) {
      const image = new FakeImage()
      image.attributes = { 'data-keenpix-label': label }
      dispatchImage(image, 'load')
    }
    await settle()
    expect(reports.map(({ label }) => label)).toEqual([null, null, null])
  })

  it('does not report one request twice', async () => {
    resources = [
      { duration: 42, encodedBodySize: 0, name: PRIVATE_URL, startTime: 5 },
    ]
    start()
    dispatchImage(new FakeImage(), 'load')
    dispatchImage(new FakeImage(), 'load')
    await settle()
    expect(reports).toMatchObject([
      { durationMs: 42, encodedBytes: null, imageId: 1 },
      { durationMs: null, encodedBytes: null, imageId: 2 },
    ])
  })

  it('uses width descriptors for selection and size', async () => {
    const image = new FakeImage()
    image.currentSrc = 'https://shop.example.com/a,b.jpg?w=1280'
    image.srcset =
      '/a,b.jpg?w=320 320w, /a,b.jpg?w=640 640w,/a,b.jpg?w=1280 1280w'
    image.naturalWidth = 400
    image.naturalHeight = 200
    start()
    dispatchImage(image, 'load')
    await settle()
    expect(reports).toMatchObject([
      {
        neededWidth: 400,
        oversized: true,
        requestedWidth: 1280,
        selection: {
          candidateCount: 3,
          density: null,
          source: 'srcset',
          width: 1280,
        },
        smallestSufficientWidth: 640,
      },
    ])
  })

  it('restores pixels for density candidates in a picture', async () => {
    const image = new FakeImage()
    image.currentSrc = 'https://shop.example.com/2x.webp'
    image.naturalWidth = 400
    image.naturalHeight = 200
    image.parentElement = {
      children: [
        {
          getAttribute: (name: string) =>
            name === 'srcset' ? '/1x.webp, /2x.webp 2x' : null,
          localName: 'source',
        },
        image,
      ],
      localName: 'picture',
    }
    Object.assign(view, { devicePixelRatio: 2 })
    start()
    dispatchImage(image, 'load')
    await settle()
    expect(reports).toMatchObject([
      {
        neededWidth: 800,
        oversized: false,
        requestedWidth: 800,
        selection: { candidateCount: 2, density: 2, source: 'picture' },
      },
    ])
  })

  it.each([
    ['media', 'not all', 800, false],
    ['media', 'all', 1600, true],
    ['type', 'image/unknown', null, null],
  ] as const)('checks picture eligibility for %s=%s', async (attribute, value, requestedWidth, oversized) => {
    const image = new FakeImage()
    image.clientWidth = 800
    image.clientHeight = 400
    const source = new FakeImage()
    source.localName = 'source'
    source.attributes = { [attribute]: value, srcset: `${PRIVATE_URL} 2x` }
    image.parentElement = { localName: 'picture', children: [source, image] }
    Object.assign(view, {
      matchMedia: (media: string) => ({ matches: media === 'all' }),
    })
    start()
    dispatchImage(image, 'load')
    await settle()
    expect(reports).toMatchObject([{ requestedWidth, oversized }])
  })

  it('fits the image inside the content box and reports the padded client box', async () => {
    const image = Object.assign(new FakeImage(), {
      clientWidth: 600,
      clientHeight: 400,
      objectFit: 'contain',
      paddingLeft: '100px',
      paddingRight: '100px',
      paddingTop: '100px',
      paddingBottom: '100px',
    })
    start()
    dispatchImage(image, 'load')
    await settle()
    expect(reports).toMatchObject([
      {
        neededWidth: 400,
        oversized: true,
        renderedWidth: 600,
        renderedHeight: 400,
      },
    ])
  })

  it('caps scale-down at the density-corrected natural size', async () => {
    const image = Object.assign(new FakeImage(), {
      clientWidth: 800,
      clientHeight: 400,
      objectFit: 'scale-down',
      naturalWidth: 400,
      naturalHeight: 200,
      srcset: `${PRIVATE_URL} 2x`,
    })
    start()
    dispatchImage(image, 'load')
    await settle()
    expect(reports).toMatchObject([
      { requestedWidth: 800, neededWidth: 400, oversized: true },
    ])
  })

  it.each([
    ['cover', 800, false],
    ['contain', 100, true],
    ['none', null, null],
  ])('accounts for object-fit: %s', async (objectFit, neededWidth, oversized) => {
    const image = new FakeImage()
    Object.assign(image, { clientHeight: 400, clientWidth: 100, objectFit })
    start()
    dispatchImage(image, 'load')
    await settle()
    expect(reports).toMatchObject([{ neededWidth, oversized }])
  })

  it('ignores rounding in natural sizes', async () => {
    const image = new FakeImage()
    image.naturalHeight = 399
    start()
    dispatchImage(image, 'load')
    await settle()
    expect(reports).toMatchObject([{ neededWidth: 400 }])
  })

  it('does not judge hidden images or SVG', async () => {
    const hidden = new FakeImage()
    hidden.clientWidth = 0
    const svg = new FakeImage()
    svg.src = 'https://cdn.example.com/logo.svg'
    svg.currentSrc = svg.src
    start()
    dispatchImage(hidden, 'load')
    dispatchImage(svg, 'load')
    await settle()
    expect(reports).toMatchObject([{ oversized: null }, { oversized: null }])
  })

  it('ignores inline images and images outside the selector', async () => {
    const inline = new FakeImage()
    inline.currentSrc = 'data:image/gif;base64,AAAA'
    const unmatched = new FakeImage()
    unmatched.matching = false
    start()
    dispatchImage(inline, 'load')
    dispatchImage(unmatched, 'load')
    await settle()
    expect(reports).toEqual([])
  })

  it('reports images that finished before start exactly once', async () => {
    const loaded = new FakeImage()
    loaded.complete = true
    const failed = new FakeImage()
    Object.assign(failed, { complete: true, naturalHeight: 0, naturalWidth: 0 })
    failed.decode = () => Promise.reject(new Error('broken'))
    page.images = [loaded, failed, new FakeImage()]
    start()
    dispatchImage(loaded, 'load')
    dispatchImage(failed, 'error')
    await settle()
    expect(reports.map(({ type }) => type)).toEqual(['load', 'error'])
  })

  it('reports an image LCP once, when the page is hidden', async () => {
    const image = new FakeImage()
    start()
    const [observer] = FakeObserver.instances
    observer.records = [
      { element: image, size: 80_000, startTime: 700, url: PRIVATE_URL },
    ]
    page.dispatchEvent(new Event('visibilitychange'))
    page.visibilityState = 'hidden'
    page.dispatchEvent(new Event('visibilitychange'))
    view.dispatchEvent(new Event('pagehide'))
    await settle()
    expect(reports).toEqual([
      {
        area: 80_000,
        imageId: 1,
        label: null,
        lazy: false,
        timeMs: 600,
        type: 'lcp',
      },
    ])
    expect(observer.connected).toBe(false)
  })

  it('does not report an image that text overtook as LCP', async () => {
    start()
    FakeObserver.instances[0].records = [
      { element: new FakeImage(), size: 10, startTime: 1 },
      { element: {}, size: 20, startTime: 2 },
    ]
    view.dispatchEvent(new Event('pagehide'))
    await settle()
    expect(reports).toEqual([])
  })

  it.each([
    {
      requestStart: 350,
      startTime: 320,
      responseEnd: 580,
      delay: 150,
      load: 230,
      render: 120,
    },
    {
      requestStart: 0,
      startTime: 320,
      responseEnd: 580,
      delay: 120,
      load: 260,
      render: 120,
    },
    {
      requestStart: 40,
      startTime: 30,
      responseEnd: 175,
      delay: 0,
      load: 0,
      render: 500,
    },
  ])('attributes the image paint once after activation for requestStart $requestStart', async ({
    requestStart,
    startTime,
    responseEnd,
    delay,
    load,
    render,
  }) => {
    const image = new FakeImage()
    resources = [
      {
        name: PRIVATE_URL,
        initiatorType: 'link',
        startTime,
        requestStart,
        responseEnd,
      },
    ]
    start({ includeLcpPhases: true })
    dispatchImage(image, 'load')
    FakeObserver.instances[0].records = [
      {
        element: image,
        size: 80_000,
        startTime: 700,
        renderTime: 700,
        url: PRIVATE_URL,
      },
    ]
    view.dispatchEvent(new Event('pagehide'))
    await settle()
    expect(reports).toMatchObject([
      { type: 'load', imageId: 1 },
      {
        type: 'lcp',
        imageId: 1,
        timeMs: 600,
        phases: {
          timeToFirstByteMs: 100,
          resourceLoadDelayMs: delay,
          resourceLoadDurationMs: load,
          elementRenderDelayMs: render,
        },
      },
    ])
    expect(JSON.stringify(reports)).not.toMatch(PRIVATE_TEXT)
  })

  it('ignores later requests for the same URL and excludes prerender time', async () => {
    navigation = { activationStart: 400, responseStart: 190 }
    const image = new FakeImage()
    resources = [
      {
        name: PRIVATE_URL,
        initiatorType: 'img',
        startTime: 200,
        responseEnd: 520,
      },
      {
        name: PRIVATE_URL,
        initiatorType: 'img',
        startTime: 760,
        responseEnd: 910,
      },
    ]
    start({ includeLcpPhases: true })
    FakeObserver.instances[0].records = [
      {
        element: image,
        size: 80_000,
        startTime: 700,
        renderTime: 700,
        url: PRIVATE_URL,
      },
    ]
    view.dispatchEvent(new Event('pagehide'))
    await settle()
    expect(reports).toMatchObject([
      {
        timeMs: 300,
        phases: {
          timeToFirstByteMs: 0,
          resourceLoadDelayMs: 0,
          resourceLoadDurationMs: 120,
          elementRenderDelayMs: 180,
        },
      },
    ])
  })

  it.each([
    'missing',
    'duplicate',
    'later',
    'changed',
    'no-paint',
    'unrelated',
  ])('keeps LCP but omits uncertain attribution for %s timing', async (reason) => {
    const image = new FakeImage()
    const resource = {
      name: PRIVATE_URL,
      initiatorType: reason === 'unrelated' ? 'fetch' : 'img',
      startTime: 300,
      requestStart: 0,
      responseEnd: reason === 'later' ? 810 : 500,
    }
    if (reason !== 'missing') {
      resources.push(resource)
    }
    if (reason === 'duplicate') {
      resources.push({ ...resource })
    }
    start({ includeLcpPhases: true })
    FakeObserver.instances[0].records = [
      {
        element: image,
        size: 80_000,
        startTime: 700,
        renderTime: reason === 'no-paint' ? 0 : 700,
        url: PRIVATE_URL,
      },
    ]
    if (reason === 'changed') {
      image.currentSrc = 'https://example.net/replacement.jpg'
    }
    view.dispatchEvent(new Event('pagehide'))
    await settle()
    expect(reports).toMatchObject([{ type: 'lcp', timeMs: 600, phases: null }])
  })

  it('emits one anonymous shift for the affected images and keeps their load IDs', async () => {
    const onLayoutShift = vi.fn()
    const image = new FakeImage()
    image.attributes['data-keenpix-label'] = 'cover'
    const other = new FakeImage()
    other.attributes['data-keenpix-label'] = PRIVATE_URL
    const stop = start({ onLayoutShift })
    dispatchImage(image, 'load')
    const observer = FakeObserver.instances.find(
      (item) => item.observe.mock.calls[0][0].type === 'layout-shift',
    )
    expect(observer?.observe).toHaveBeenCalledWith({
      type: 'layout-shift',
      buffered: false,
    })
    observer?.callback({
      getEntries: () => [
        {
          value: 0.07,
          startTime: 400,
          hadRecentInput: false,
          sources: [
            { node: image },
            { node: image },
            { node: other },
            { node: null },
          ],
        },
      ],
    })
    await settle()
    expect(reports).toMatchObject([{ type: 'load', imageId: 1 }])
    expect(onLayoutShift).toHaveBeenCalledExactlyOnceWith({
      score: 0.07,
      startTime: 400,
      images: [
        { imageId: 1, label: 'cover', lazy: false },
        { imageId: 2, label: null, lazy: false },
      ],
    })
    expect(JSON.stringify(onLayoutShift.mock.calls)).not.toMatch(PRIVATE_TEXT)
    stop()
    expect(observer?.connected).toBe(false)
  })

  it('skips input, unknown sources and excluded images, and drops pending shifts on stop', async () => {
    const onLayoutShift = vi.fn()
    const image = new FakeImage()
    const outside = new FakeImage()
    Object.assign(page, { contains: (node: unknown) => node !== outside })
    const stop = start({ onLayoutShift })
    const observer = FakeObserver.instances.find(
      (item) => item.observe.mock.calls[0][0].type === 'layout-shift',
    )
    const entry = {
      value: 0.1,
      startTime: 520,
      hadRecentInput: false,
      sources: [{ node: image }],
    }
    observer?.callback({
      getEntries: () => [
        { ...entry, hadRecentInput: true },
        { ...entry, sources: undefined },
        {
          ...entry,
          sources: [
            { node: outside },
            { node: {} },
            { node: Object.assign(new FakeImage(), { matching: false }) },
            {
              node: Object.assign(new FakeImage(), {
                currentSrc: 'data:image/png;base64,AAAA',
              }),
            },
          ],
        },
      ],
    })
    await settle()
    expect(onLayoutShift).not.toHaveBeenCalled()
    observer?.callback({ getEntries: () => [entry] })
    stop()
    await settle()
    expect(onLayoutShift).not.toHaveBeenCalled()
  })

  it('does not observe layout shifts by default', () => {
    const stop = start()
    expect(FakeObserver.instances).toHaveLength(1)
    expect(FakeObserver.instances[0].observe.mock.calls[0][0].type).toBe(
      'largest-contentful-paint',
    )
    stop()
  })

  it('works without optional browser APIs', async () => {
    vi.stubGlobal('PerformanceObserver', undefined)
    vi.stubGlobal('performance', undefined)
    const stop = start({ onLayoutShift: vi.fn() })
    dispatchImage(new FakeImage(), 'load')
    await settle()
    expect(reports).toMatchObject([{ durationMs: null, type: 'load' }])
    expect(stop).not.toThrow()
  })

  it('removes everything and drops pending reports on stop', async () => {
    const image = new FakeImage()
    const stop = start()
    expect(page.listenerCount).toBe(3)
    dispatchImage(image, 'load')
    stop()
    expect(page.listenerCount).toBe(0)
    expect(view.listenerCount).toBe(0)
    stop()
    dispatchImage(image, 'error')
    page.visibilityState = 'hidden'
    page.dispatchEvent(new Event('visibilitychange'))
    await settle()
    expect(reports).toEqual([])
    expect(FakeObserver.instances[0].connected).toBe(false)
  })

  it('lets a callback stop the monitor during the first scan', async () => {
    page.images = [new FakeImage(), new FakeImage()]
    for (const image of page.images) {
      image.complete = true
    }
    const onReport = vi.fn(() => stop())
    const stop = startImageMonitor({ onReport })
    await settle()
    expect(onReport).toHaveBeenCalledTimes(1)
  })
})
