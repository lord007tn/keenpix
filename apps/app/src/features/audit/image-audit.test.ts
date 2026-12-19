// @vitest-environment jsdom

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ImageAudit } from './image-audit'

vi.mock('@tanstack/react-router', () => ({ Link: 'a' }))
vi.mock('@/features/blog/blog-chrome', () => ({
  SiteFooter: () => null,
  SiteHeader: () => null,
}))

interface PendingRequest {
  finish: (response: Response) => void
  signal: AbortSignal
  url: string
}

let root: Root
let container: HTMLDivElement
let requests: Map<string, PendingRequest>

function createReport(wastedBytes: number, host = 'example.org') {
  return {
    finalDisplayedUrl: `https://${host}/`,
    configSettings: { formFactor: 'desktop' },
    audits: {
      'largest-contentful-paint': { numericValue: 1850 },
      'image-delivery-insight': {
        details: {
          items: [
            {
              url: `https://${host}/car.jpg`,
              totalBytes: 102_400,
              wastedBytes,
            },
          ],
        },
      },
    },
  }
}

function findButton(label: string) {
  return [...container.querySelectorAll('button')].find(
    (button) => button.textContent?.trim() === label,
  )
}

async function submit(device: string, url = 'https://example.org/') {
  const input = container.querySelector<HTMLInputElement>('#page')
  const radio = container.querySelector<HTMLInputElement>(
    `input[value="${device}"]`,
  )
  if (!(input && radio)) {
    throw new Error('Missing form controls')
  }
  input.value = url
  radio.checked = true
  await act(() => {
    input.form?.dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true }),
    )
  })
}

async function finish(device: string, status: number, body: unknown = {}) {
  await act(async () => {
    requests.get(device)?.finish(Response.json(body, { status }))
    await vi.advanceTimersByTimeAsync(0)
  })
}

async function openFile(...contents: string[]) {
  const input = container.querySelector<HTMLInputElement>('input[type="file"]')
  if (!input) {
    throw new Error('Missing file picker')
  }
  Object.defineProperty(input, 'files', {
    configurable: true,
    value: contents.map((content) => ({
      size: content.length,
      text: async () => content,
    })),
  })
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }))
    await vi.advanceTimersByTimeAsync(0)
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  requests = new Map()
  vi.stubGlobal(
    'fetch',
    vi.fn(
      (endpoint: URL, { signal }: { signal: AbortSignal }) =>
        new Promise<Response>((resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason))
          requests.set(endpoint.searchParams.get('strategy') ?? '', {
            finish: resolve,
            signal,
            url: endpoint.searchParams.get('url') ?? '',
          })
        }),
    ),
  )
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  act(() => root.render(createElement(ImageAudit)))
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('audits both devices from one submission and never adds their savings', async () => {
  await submit('both')
  expect([...requests.keys()]).toEqual(['mobile', 'desktop'])
  expect(requests.get('desktop')?.url).toBe('https://example.org/')

  await finish('desktop', 200, { lighthouseResult: createReport(20_480) })
  expect(container.textContent).toContain(
    'Desktop: audit complete for example.org',
  )
  expect(container.textContent).toContain('Mobile: checking image delivery')
  expect(findButton('Download report')).toBeUndefined()

  await finish('mobile', 200, { lighthouseResult: createReport(10_240) })
  expect(
    [...container.querySelectorAll('dl')].map((list) => list.textContent),
  ).toEqual([
    'Estimated image savings10.0 KBMeasured page LCP (lab)1.85 sFlagged images1',
    'Estimated image savings20.0 KBMeasured page LCP (lab)1.85 sFlagged images1',
  ])
  expect(container.textContent).not.toContain('30.0 KB')
  expect(container.textContent).toContain('do not add their savings together')
})

it('sends one request for a single device', async () => {
  await submit('desktop')
  expect([...requests.keys()]).toEqual(['desktop'])
})

it('keeps a finished device when the other hits the quota, then retries only that one', async () => {
  await submit('both')
  await finish('mobile', 200, { lighthouseResult: createReport(10_240) })
  await finish('desktop', 429)
  expect(container.querySelectorAll('dl')).toHaveLength(1)
  expect(container.textContent).toContain(
    'Desktop: Google’s public audit quota is full',
  )
  expect(findButton('Retry mobile')).toBeUndefined()

  requests.clear()
  await act(async () => findButton('Retry desktop')?.click())
  expect([...requests.keys()]).toEqual(['desktop'])
  expect(container.querySelectorAll('dl')).toHaveLength(1)
  await finish('desktop', 200, { lighthouseResult: createReport(20_480) })
  expect(container.querySelectorAll('dl')).toHaveLength(2)
  expect(container.textContent).not.toContain('quota is full')
})

it('reports different failures separately', async () => {
  await submit('both')
  await finish('mobile', 500)
  await finish('desktop', 200, { lighthouseResult: {} })
  expect(container.textContent).toContain(
    'Mobile: PageSpeed could not analyze this address',
  )
  expect(container.textContent).toContain(
    'Desktop: PageSpeed returned no usable image data',
  )
  expect(findButton('Download report')).toBeUndefined()
})

it('keeps finished results when the other device times out', async () => {
  await submit('both')
  await finish('mobile', 200, { lighthouseResult: createReport(10_240) })
  await act(() => vi.advanceTimersByTimeAsync(90_000))
  expect(container.querySelectorAll('dl')).toHaveLength(1)
  expect(container.textContent).toContain(
    'Desktop: PageSpeed did not finish within 90 seconds',
  )
})

it('cancels pending devices, keeps finished ones and keeps focus on the results', async () => {
  await submit('both')
  await finish('mobile', 200, { lighthouseResult: createReport(10_240) })
  await act(async () => findButton('Cancel')?.click())
  expect(requests.get('desktop')?.signal.aborted).toBe(true)
  expect(container.textContent).toContain('Desktop: Canceled before')
  expect(container.querySelectorAll('dl')).toHaveLength(1)
  expect(document.activeElement?.getAttribute('aria-label')).toBe(
    'Audit results',
  )
})

it('aborts every pending request on unmount', async () => {
  await submit('both')
  act(() => root.unmount())
  expect(
    [...requests.values()].map((request) => request.signal.aborted),
  ).toEqual([true, true])
})

it('clears old results on a new submission, including an invalid one', async () => {
  await submit('mobile')
  await finish('mobile', 200, { lighthouseResult: createReport(10_240) })
  expect(container.querySelectorAll('dl')).toHaveLength(1)

  requests.clear()
  await submit('both', 'https://example.org/?token=abc')
  expect(requests.size).toBe(0)
  expect(container.querySelectorAll('dl')).toHaveLength(0)
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    'without credentials, query parameters or fragments',
  )
})

it('opens a local report without a network request and explains a bad file', async () => {
  await openFile(JSON.stringify(createReport(10_240, 'local.example')))
  expect(container.textContent).toContain(
    'Local report, desktop: audit complete for local.example',
  )
  await openFile('<html>')
  expect(container.textContent).toContain('This file is not valid JSON')
  expect(container.querySelectorAll('dl')).toHaveLength(0)
  expect(fetch).not.toHaveBeenCalled()
})

it('compares local reports for the same page in mobile-first order without fetching', async () => {
  const mobile = {
    ...createReport(10_240),
    configSettings: { formFactor: 'mobile' },
  }
  const desktop = createReport(30_720)
  await openFile(
    JSON.stringify(desktop),
    JSON.stringify({ lighthouseResult: mobile }),
  )
  expect(
    [...container.querySelectorAll('dl')].map(
      (list) => list.querySelector('dd')?.textContent,
    ),
  ).toEqual(['10.0 KB', '30.0 KB'])
  expect(findButton('Download report')).toBeDefined()
  expect(requests.size).toBe(0)
})

it('rejects unrelated or duplicate local runs without revealing the page or retaining previous results', async () => {
  const report = createReport(10_240)
  await openFile(JSON.stringify(report))
  for (const other of [
    report,
    {
      ...report,
      configSettings: { formFactor: 'mobile' },
      finalDisplayedUrl: 'https://example.org/?private=hidden',
    },
  ]) {
    await openFile(JSON.stringify(report), JSON.stringify(other))
    expect(container.textContent).toContain('same final page URL')
    expect(container.textContent).not.toContain('private=hidden')
    expect(findButton('Download report')).toBeUndefined()
    expect(container.querySelectorAll('dl')).toHaveLength(0)
  }
  await openFile('{}', '{}', '{}')
  expect(container.textContent).toContain('Choose one report')
  expect(requests.size).toBe(0)
})

it('downloads the report from memory and releases it', async () => {
  const create = vi.fn((_: Blob) => 'blob:report')
  const revoke = vi.fn()
  vi.stubGlobal(
    'URL',
    class extends URL {
      static override createObjectURL = create
      static override revokeObjectURL = revoke
    },
  )
  const click = vi
    .spyOn(HTMLAnchorElement.prototype, 'click')
    .mockReturnValue(undefined)
  await submit('both')
  await finish('mobile', 200, { lighthouseResult: createReport(10_240) })
  await finish('desktop', 429)
  act(() => findButton('Download report')?.click())
  expect(click).toHaveBeenCalledOnce()
  vi.advanceTimersByTime(1000)
  expect(revoke).toHaveBeenCalledWith('blob:report')

  vi.useRealTimers()
  const text = await new Promise((resolve) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.readAsText(create.mock.calls[0][0])
  })
  expect(text).toContain('#1 example.org (Lighthouse item 1)')
  expect(text).not.toContain('car.jpg')
  expect(text).toContain('## Desktop\n\nThis audit did not finish')
})
