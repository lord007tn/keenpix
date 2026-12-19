export interface ImageMonitorOptions {
  /** Include an image LCP timing breakdown when the browser exposes it. */
  includeLcpPhases?: boolean
  /** Opt in to unexpected shifts that moved one or more monitored images. */
  onLayoutShift?: (report: ImageLayoutShiftReport) => void
  /** Receives load, error and LCP reports. The monitor never stores or sends them. */
  onReport: (report: ImageMonitorReport) => void
  /**
   * Requested pixels per axis, divided by the pixels needed, at which an image
   * counts as oversized. Defaults to 2.
   */
  oversizedRatio?: number
  /** Where to look for images. Defaults to `document`. */
  root?: Document | Element | ShadowRoot
  /** Which images to monitor. Defaults to `img`. */
  selector?: string
}

export interface ImageMonitorSelection {
  /** Number of candidates in the matched `srcset`. Zero for plain `src`. */
  candidateCount: number
  /** Density descriptor of the selected candidate, such as 2 for `2x`. */
  density: number | null
  source: 'picture' | 'src' | 'srcset'
  /** Width descriptor of the selected candidate, such as 640 for `640w`. */
  width: number | null
}

interface ImageMonitorReportBase {
  /** Number assigned to the `<img>` element for the life of this monitor. */
  imageId: number
  /** Value of `data-keenpix-label`, when it is a short slug. */
  label: string | null
  /** Whether the element uses `loading="lazy"`. */
  lazy: boolean
}

interface ImageMonitorRequestReport extends ImageMonitorReportBase {
  /** Browser-measured request time, including queueing and redirects. */
  durationMs: number | null
  /** Null when the current URL has no unambiguous match in the markup. */
  selection: ImageMonitorSelection | null
}

export interface ImageMonitorLoadReport extends ImageMonitorRequestReport {
  devicePixelRatio: number
  /** Compressed body size. Null when the browser does not expose it. */
  encodedBytes: number | null
  /** Device pixels needed across to fill the rendered box. */
  neededWidth: number | null
  /** Null when the monitor cannot compare the sizes. */
  oversized: boolean | null
  renderedHeight: number
  renderedWidth: number
  /** Width descriptor when there is one, otherwise the image's own width. */
  requestedWidth: number | null
  /** Smallest `w` candidate that covers `neededWidth`. */
  smallestSufficientWidth: number | null
  type: 'load'
}

export interface ImageMonitorErrorReport extends ImageMonitorRequestReport {
  type: 'error'
}

export interface ImageMonitorLcpReport extends ImageMonitorReportBase {
  /** Visible area in CSS pixels, as measured by the browser. */
  area: number
  /** Omitted by default. Null if the timings cannot be matched reliably. */
  phases?: {
    timeToFirstByteMs: number
    resourceLoadDelayMs: number
    resourceLoadDurationMs: number
    elementRenderDelayMs: number
  } | null
  /** Largest Contentful Paint time since navigation or activation. */
  timeMs: number
  type: 'lcp'
}

export interface ImageLayoutShiftReport {
  /** Affected images identified by the browser, not necessarily the cause. */
  images: ImageMonitorReportBase[]
  /** The whole shift's score. Count it once even when several images moved. */
  score: number
  /** Performance timeline timestamp in milliseconds. */
  startTime: number
}

interface LayoutShiftEntry extends PerformanceEntry {
  hadRecentInput: boolean
  sources?: { node: Node | null }[]
  value: number
}

export type ImageMonitorReport =
  | ImageMonitorErrorReport
  | ImageMonitorLcpReport
  | ImageMonitorLoadReport

interface LargestContentfulPaintEntry extends PerformanceEntry {
  element: Element | null
  renderTime: number
  size: number
  url: string
}

const HTTP_URL = /^https?:/i
const LABEL = /^[a-z0-9][a-z0-9_-]{0,63}$/i
const SRCSET_CANDIDATE =
  /([^\s,]\S*[^\s,]|[^\s,])(?:\s+(\d*\.?\d+(?:e[+-]?\d+)?)([wx]))?(?=\s|,|$)/gi
const LCP_ENTRY_TYPE = 'largest-contentful-paint'

function measureLcpPhases(
  paint: LargestContentfulPaintEntry,
  currentSrc: string,
  activation: number,
  responseStart?: number,
) {
  if (
    !responseStart ||
    responseStart > paint.startTime ||
    !paint.renderTime ||
    paint.url !== currentSrc ||
    !performance.getEntriesByName
  ) {
    return null
  }
  // Another fetch of this URL may have started after the image was painted.
  const matches = (
    performance.getEntriesByName(
      paint.url,
      'resource',
    ) as PerformanceResourceTiming[]
  ).filter(
    (entry) =>
      entry.startTime <= paint.startTime &&
      (entry.initiatorType === 'img' ||
        entry.initiatorType === 'link' ||
        entry.initiatorType === 'early-hints'),
  )
  const [resource] = matches
  if (matches.length !== 1 || !resource) {
    return null
  }

  // Cross-origin timing can hide requestStart. The fetch start remains visible.
  const start = resource.requestStart || resource.startTime
  const end = resource.responseEnd
  if (!(start >= 0 && end > 0 && start <= end && end <= paint.startTime)) {
    return null
  }
  // Early hints and prerendering can overlap the document response. Charge
  // overlapping time only once and exclude everything before activation.
  const firstByte = Math.max(activation, responseStart)
  const loadStart = Math.max(firstByte, start)
  const loadEnd = Math.max(loadStart, end)
  return {
    timeToFirstByteMs: firstByte - activation,
    resourceLoadDelayMs: loadStart - firstByte,
    resourceLoadDurationMs: loadEnd - loadStart,
    elementRenderDelayMs: Math.max(0, paint.startTime - loadEnd),
  }
}

function parseSrcset(srcset: string, baseUrl: string) {
  return [...srcset.matchAll(SRCSET_CANDIDATE)].flatMap(
    ([, candidateUrl, value, unit]) => {
      try {
        const isWidth = unit?.toLowerCase() === 'w'
        return [
          {
            density: isWidth ? null : Number(value ?? 1),
            url: new URL(candidateUrl, baseUrl).href,
            width: isWidth ? Number(value) : null,
          },
        ]
      } catch {
        return []
      }
    },
  )
}

function getSelection(image: HTMLImageElement) {
  const sources: {
    kind: 'picture' | 'srcset'
    srcset: string
    uncertain?: boolean
  }[] = []
  const parent = image.parentElement
  if (parent?.localName === 'picture') {
    for (const child of parent.children) {
      if (child === image) {
        break
      }
      if (child.localName === 'source') {
        const media = child.getAttribute('media')?.trim()
        const matches = media ? window.matchMedia?.(media).matches : true
        if (matches === false) {
          continue
        }
        sources.push({
          kind: 'picture',
          srcset: child.getAttribute('srcset') ?? '',
          uncertain:
            matches === undefined ||
            Boolean(child.getAttribute('type')?.trim()),
        })
      }
    }
  }
  sources.push({ kind: 'srcset', srcset: image.srcset })

  // currentSrc identifies the URL, but doesn't expose MIME support or which
  // source won when a typed source shares that URL with the fallback.
  let possible:
    | { selection: ImageMonitorSelection; widths: number[] }
    | undefined
  for (const { kind, srcset, uncertain } of sources) {
    const candidates = parseSrcset(srcset, image.baseURI)
    const [selected, duplicate] = candidates.filter(
      ({ url }) => url === image.currentSrc,
    )
    if (selected) {
      if (possible || duplicate) {
        return { selection: null, widths: [] }
      }
      possible = {
        selection: {
          candidateCount: candidates.length,
          density: selected.density,
          source: kind,
          width: selected.width,
        },
        widths: candidates.flatMap(({ width }) => width ?? []),
      }
      if (!uncertain) {
        return possible
      }
    }
  }

  if (possible) {
    return image.src === image.currentSrc
      ? { selection: null, widths: [] }
      : possible
  }

  return {
    selection:
      image.src === image.currentSrc
        ? ({
            candidateCount: 0,
            density: null,
            source: 'src',
            width: null,
          } satisfies ImageMonitorSelection)
        : null,
    widths: [],
  }
}

function measureSize(image: HTMLImageElement, oversizedRatio: number) {
  const { selection, widths } = getSelection(image)
  const { clientHeight, clientWidth, naturalHeight, naturalWidth } = image
  const devicePixelRatio = window.devicePixelRatio || 1

  // naturalWidth is already divided by the candidate density, and for `w`
  // candidates that density depends on `sizes`. Use the descriptor instead.
  const requestedWidth = selection
    ? (selection.width ??
      (Math.round(naturalWidth * (selection.density ?? 1)) || null))
    : null

  const currentUrl = new URL(image.currentSrc)
  const isSvg =
    currentUrl.pathname.toLowerCase().endsWith('.svg') ||
    currentUrl.searchParams.get('fmt') === 'svg'
  const style = getComputedStyle(image)
  const { objectFit } = style
  const width =
    clientWidth -
    (Number.parseFloat(style.paddingLeft) || 0) -
    (Number.parseFloat(style.paddingRight) || 0)
  const height =
    clientHeight -
    (Number.parseFloat(style.paddingTop) || 0) -
    (Number.parseFloat(style.paddingBottom) || 0)
  const isRendered = width > 0 && height > 0
  const hasNaturalSize = naturalWidth > 0 && naturalHeight > 0

  let neededWidth: number | null = null
  if (isRendered && hasNaturalSize && !isSvg && objectFit !== 'none') {
    const scaledWidth = (height * naturalWidth) / naturalHeight
    // Browsers round natural sizes, so treat nearly equal ratios as equal.
    const widthForHeight =
      Math.abs(scaledWidth - width) <= width * 0.01 ? width : scaledWidth
    let cssWidth = width
    if (objectFit === 'cover') {
      cssWidth = Math.max(width, widthForHeight)
    } else if (objectFit === 'contain') {
      cssWidth = Math.min(width, widthForHeight)
    } else if (objectFit === 'scale-down') {
      cssWidth = Math.min(naturalWidth, width, widthForHeight)
    }
    neededWidth = Math.ceil(cssWidth * devicePixelRatio)
  }

  const sufficientWidths = widths.filter(
    (width) => neededWidth !== null && width >= neededWidth,
  )

  return {
    devicePixelRatio,
    neededWidth,
    oversized:
      requestedWidth !== null && neededWidth !== null
        ? requestedWidth >= neededWidth * oversizedRatio
        : null,
    renderedHeight: clientHeight,
    renderedWidth: clientWidth,
    requestedWidth,
    selection,
    smallestSufficientWidth: sufficientWidths.length
      ? Math.min(...sufficientWidths)
      : null,
  }
}

/**
 * Measures images on the current page and passes reports to `onReport`.
 * Nothing runs until you call it. It returns a function that stops monitoring.
 */
export function startImageMonitor(options: ImageMonitorOptions) {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return () => undefined
  }

  const {
    onLayoutShift,
    onReport,
    oversizedRatio = 2,
    root = document,
    selector = 'img',
  } = options
  const imageIds = new WeakMap<Element, number>()
  const scannedUrls = new WeakMap<Element, string>()
  const reportedRequests = new WeakSet<PerformanceResourceTiming>()
  let nextImageId = 1
  let stopped = false

  // A microtask keeps callback errors away from the page's own event handling,
  // and lets a callback stop the monitor during the first scan.
  const emit = (report: ImageMonitorReport) => {
    queueMicrotask(() => {
      if (!stopped) {
        onReport(report)
      }
    })
  }

  const identify = (image: HTMLImageElement) => {
    const imageId = imageIds.get(image) ?? nextImageId++
    imageIds.set(image, imageId)
    const label = image.getAttribute('data-keenpix-label')
    return {
      imageId,
      label: label && LABEL.test(label) ? label : null,
      lazy: image.getAttribute('loading')?.toLowerCase() === 'lazy',
    }
  }

  const measureRequest = (url: string) => {
    const entry = globalThis.performance
      ?.getEntriesByName?.(url, 'resource')
      .at(-1) as PerformanceResourceTiming | undefined
    // Images served from memory add no entry, so do not reuse an earlier one.
    if (!entry || reportedRequests.has(entry)) {
      return { durationMs: null, encodedBytes: null }
    }
    reportedRequests.add(entry)
    return {
      durationMs: entry.duration > 0 ? entry.duration : null,
      encodedBytes: entry.encodedBodySize > 0 ? entry.encodedBodySize : null,
    }
  }

  const reportImage = (image: HTMLImageElement, type: 'error' | 'load') => {
    const { durationMs, encodedBytes } = measureRequest(image.currentSrc)
    if (type === 'error') {
      emit({
        ...identify(image),
        durationMs,
        selection: getSelection(image).selection,
        type,
      })
      return
    }
    emit({
      ...identify(image),
      ...measureSize(image, oversizedRatio),
      durationMs,
      encodedBytes,
      type,
    })
  }

  const handleImageEvent = (event: Event) => {
    const image = event.target
    if (
      !(image instanceof HTMLImageElement && image.matches(selector)) ||
      (event.type !== 'load' && event.type !== 'error')
    ) {
      return
    }
    // The first scan can see an image before its queued event is dispatched.
    const scannedUrl = scannedUrls.get(image)
    scannedUrls.delete(image)
    if (HTTP_URL.test(image.currentSrc) && scannedUrl !== image.currentSrc) {
      reportImage(image, event.type)
    }
  }

  for (const image of root.querySelectorAll(selector)) {
    if (
      !(
        image instanceof HTMLImageElement &&
        image.complete &&
        HTTP_URL.test(image.currentSrc)
      )
    ) {
      continue
    }
    const url = image.currentSrc
    if (image.naturalWidth > 0) {
      scannedUrls.set(image, url)
      reportImage(image, 'load')
    } else if (typeof image.decode === 'function') {
      // Zero width means a failed image or an SVG without dimensions. Only
      // decode() tells them apart, and it does not request a finished image.
      scannedUrls.set(image, url)
      const reportSettled = (type: 'error' | 'load') => {
        if (!stopped && image.complete && image.currentSrc === url) {
          reportImage(image, type)
        }
      }
      image.decode().then(
        () => reportSettled('load'),
        () => reportSettled('error'),
      )
    }
  }

  // Image events do not bubble, but they do reach capturing listeners. This
  // also covers images added later without a MutationObserver.
  root.addEventListener('load', handleImageEvent, true)
  root.addEventListener('error', handleImageEvent, true)

  let shiftObserver: PerformanceObserver | undefined
  if (
    onLayoutShift &&
    typeof PerformanceObserver !== 'undefined' &&
    PerformanceObserver.supportedEntryTypes?.includes('layout-shift')
  ) {
    try {
      shiftObserver = new PerformanceObserver((list) => {
        for (const entry of list.getEntries() as LayoutShiftEntry[]) {
          if (entry.hadRecentInput !== false || !entry.sources?.length) {
            continue
          }
          const moved = new Set<HTMLImageElement>()
          for (const { node } of entry.sources) {
            if (
              node instanceof HTMLImageElement &&
              root.contains(node) &&
              node.matches(selector) &&
              HTTP_URL.test(node.currentSrc)
            ) {
              moved.add(node)
            }
          }
          if (moved.size) {
            const report = {
              images: Array.from(moved, identify),
              score: entry.value,
              startTime: entry.startTime,
            }
            queueMicrotask(() => {
              if (!stopped) {
                onLayoutShift(report)
              }
            })
          }
        }
      })
      // Never replay layout shifts that happened before consent.
      shiftObserver.observe({ type: 'layout-shift', buffered: false })
    } catch {
      shiftObserver?.disconnect()
    }
  }

  let lcpObserver: PerformanceObserver | undefined
  let lcpEntry: LargestContentfulPaintEntry | undefined

  const keepLatestLcp = (entries: PerformanceEntryList) => {
    lcpEntry =
      (entries.at(-1) as LargestContentfulPaintEntry | undefined) ?? lcpEntry
  }

  const stopLcp = () => {
    lcpObserver?.disconnect()
    lcpObserver = undefined
    lcpEntry = undefined
    document.removeEventListener('visibilitychange', finishLcp, true)
    window.removeEventListener('pagehide', finishLcp, true)
  }

  // The browser can replace its candidate until the page is hidden, so report
  // once at that point instead of reporting images that text later overtakes.
  function finishLcp(event: Event) {
    if (event.type !== 'pagehide' && document.visibilityState !== 'hidden') {
      return
    }
    keepLatestLcp(lcpObserver?.takeRecords() ?? [])
    const image = lcpEntry?.element
    if (
      lcpEntry &&
      image instanceof HTMLImageElement &&
      root.contains(image) &&
      image.matches(selector) &&
      HTTP_URL.test(image.currentSrc)
    ) {
      const navigation = performance.getEntriesByType?.('navigation').at(0) as
        | (PerformanceNavigationTiming & { activationStart?: number })
        | undefined
      const activation = navigation?.activationStart ?? 0
      emit({
        ...identify(image),
        area: lcpEntry.size,
        timeMs: Math.max(0, lcpEntry.startTime - activation),
        ...(options.includeLcpPhases
          ? {
              phases: measureLcpPhases(
                lcpEntry,
                image.currentSrc,
                activation,
                navigation?.responseStart,
              ),
            }
          : {}),
        type: 'lcp',
      })
    }
    stopLcp()
  }

  if (
    typeof PerformanceObserver !== 'undefined' &&
    PerformanceObserver.supportedEntryTypes?.includes(LCP_ENTRY_TYPE) &&
    document.visibilityState !== 'hidden'
  ) {
    try {
      lcpObserver = new PerformanceObserver((list) =>
        keepLatestLcp(list.getEntries()),
      )
      lcpObserver.observe({ buffered: true, type: LCP_ENTRY_TYPE })
      document.addEventListener('visibilitychange', finishLcp, true)
      window.addEventListener('pagehide', finishLcp, true)
    } catch {
      stopLcp()
    }
  }

  return () => {
    stopped = true
    root.removeEventListener('load', handleImageEvent, true)
    root.removeEventListener('error', handleImageEvent, true)
    shiftObserver?.disconnect()
    stopLcp()
  }
}
