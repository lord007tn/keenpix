// @vitest-environment jsdom

import { verifyTransformSignature } from '@keenpix/transform'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Project } from '@/shared/types'
import { signTransformUrl } from '../../../../../packages/sdk/src/signing'

const mocks = vi.hoisted(() => ({
  context: { cloud: true, orgRole: 'owner' as string | null },
}))
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to }: { children: React.ReactNode; to: string }) =>
    createElement('a', { href: to }, children),
  useRouteContext: () => mocks.context,
}))

import { QuickStart } from './quick-start'

const project: Project = {
  id: 'synthetic-project',
  orgId: 'synthetic-org',
  name: 'Synthetic project',
  origin: 'https://assets.example.com/',
  allowedOrigins: ['assets.example.com'],
  autoFormat: true,
  color1: '#000000',
  color2: '#ffffff',
  createdAt: '2026-01-01T00:00:00Z',
  defaultDpr: 1,
  defaultFit: 'cover',
  defaultQuality: 80,
  maxWidth: null,
  requireSignedUrls: false,
  signedUrlTtlSeconds: null,
  stripMetadata: true,
  watermarkEnabled: false,
  watermarkMargin: 0,
  watermarkOpacity: 100,
  watermarkPosition: 'center',
  watermarkScale: 10,
  watermarkUrl: null,
}
const photo = 'https://assets.example.com/a/photo.jpg?v=2&crop=1'
let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  mocks.context = { cloud: true, orgRole: 'owner' }
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

function render(overrides: Partial<Project> = {}) {
  act(() =>
    root.render(
      createElement(QuickStart, { project: { ...project, ...overrides } }),
    ),
  )
}

function fill(label: string, value: string) {
  const input = Array.from(container.querySelectorAll('label')).find((node) =>
    node.textContent?.startsWith(label),
  )?.control
  act(() => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    )?.set?.call(input, value)
    input?.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function submit(url: string) {
  fill('Image URL', url)
  act(() => {
    container
      .querySelector('form')
      ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })
}

function loadPreview(width: number, height: number) {
  const img = container.querySelector('img')
  Object.defineProperties(img, {
    naturalHeight: { value: height },
    naturalWidth: { value: width },
  })
  act(() => {
    img?.dispatchEvent(new Event('load'))
  })
}

function getEmbed() {
  const embed = document.createElement('div')
  embed.innerHTML = container.querySelector('pre')?.textContent ?? ''
  return embed.querySelector('img')
}

describe('first image quick start', () => {
  it('keeps the current preview through the first dashboard traffic refresh', () => {
    render()
    submit(photo)
    loadPreview(800, 400)
    act(() =>
      root.render(createElement(QuickStart, { project, initiallyOpen: false })),
    )
    expect(
      container.querySelector('[aria-expanded]')?.getAttribute('aria-expanded'),
    ).toBe('true')
    expect(getEmbed()?.width).toBe(800)
  })
  it('requests nothing until the user asks, then marks only the preview', () => {
    render()
    fill('Image URL', photo)
    expect(container.querySelector('img')).toBeNull()

    submit(photo)
    const preview = new URL(container.querySelector('img')?.src ?? '')
    expect(`${preview.origin}${preview.pathname}`).toBe(
      `https://cdn.keenpix.com/p/synthetic-project/img/${encodeURIComponent(photo)}`,
    )
    expect(preview.searchParams.has('__keenpix_preview')).toBe(true)
    expect(container.querySelector('pre')).toBeNull()

    loadPreview(800, 533)
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      '800 × 533',
    )
    for (const block of container.querySelectorAll('pre')) {
      expect(block.textContent).not.toContain('__keenpix_preview')
    }
  })

  it('produces parseable responsive HTML with escaped alt text', () => {
    render({ defaultDpr: 2, defaultFit: 'fill', maxWidth: 1000 })
    fill('Alt text', 'A "red" <kite> & string')
    submit(photo)
    loadPreview(1000, 666)

    const embed = getEmbed()
    expect(embed?.alt).toBe('A "red" <kite> & string')
    expect(embed?.getAttribute('width')).toBe('800')
    expect(embed?.getAttribute('height')).toBe('533')
    const src = new URL(embed?.src ?? '')
    expect(Object.fromEntries(src.searchParams)).toEqual({
      dpr: '1',
      fit: 'inside',
      fmt: 'auto',
      w: '800',
    })
    const candidates = embed?.srcset.split(',').map((item) => {
      const [url, descriptor] = item.trim().split(' ')
      return [new URL(url).searchParams.get('w'), descriptor]
    })
    expect(candidates).toEqual([
      ['400', '400w'],
      ['800', '800w'],
      ['1000', '1000w'],
    ])
  })

  it('bounds high-density candidates by the real image width and scales layout dimensions', () => {
    render()
    submit(photo)
    expect(
      new URL(container.querySelector('img')?.src ?? '').searchParams.get('w'),
    ).toBe('1600')
    loadPreview(1200, 630)
    expect(getEmbed()?.srcset.match(/\d+w/g)).toEqual(['400w', '800w', '1200w'])
    expect(getEmbed()?.height).toBe(420)
  })

  it('does not offer widths larger than a small original', () => {
    render()
    submit(photo)
    loadPreview(600, 300)
    expect(getEmbed()?.srcset.match(/\d+w/g)).toEqual(['400w', '600w'])
  })

  it('uses this instance and a project query when self-hosted', () => {
    mocks.context = { cloud: false, orgRole: null }
    render({ autoFormat: false })
    submit(photo)
    loadPreview(800, 533)
    const src = new URL(getEmbed()?.src ?? '')
    expect(src.origin).toBe(window.location.origin)
    expect(src.pathname).toBe(`/img/${encodeURIComponent(photo)}`)
    expect(src.searchParams.get('project')).toBe('synthetic-project')
    expect(src.searchParams.get('fmt')).toBe('webp')
    expect(container.textContent).toContain('only works on this computer')
    expect(container.textContent).not.toContain('delivery usage')
  })

  it.each([
    ['photo.jpg', 'full image URL'],
    ['ftp://assets.example.com/photo.jpg', 'full image URL'],
    ['https://user:secret@assets.example.com/photo.jpg', 'password'],
    ['https://notassets.example.com/photo.jpg', 'not an allowed host'],
  ])('rejects %s without a request and focuses the field', (url, message) => {
    render()
    submit(url)
    const input = container.querySelector('input')
    expect(container.querySelector('img')).toBeNull()
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      message,
    )
    expect(input?.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(input)
  })

  it('accepts subdomains of an allowed host', () => {
    render()
    submit('https://eu.assets.example.com/photo.jpg')
    expect(container.querySelector('img')).not.toBeNull()
  })

  it('shows allowlist settings only to people who can open them', () => {
    render()
    submit('https://other.example.net/photo.jpg')
    expect(container.querySelector('a[href="/app/settings"]')).not.toBeNull()
    mocks.context = { cloud: true, orgRole: 'member' }
    render({ id: 'member-project' })
    submit('https://other.example.net/photo.jpg')
    expect(container.querySelector('a[href="/app/settings"]')).toBeNull()
    expect(container.textContent).toContain('Ask an organization owner')
  })

  it('recovers from a failed preview with a new request', () => {
    render()
    submit(photo)
    const failed = container.querySelector('img')
    act(() => {
      failed?.dispatchEvent(new Event('error'))
    })
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      'didn’t load',
    )
    expect(container.querySelector('pre')).toBeNull()
    act(() =>
      Array.from(container.querySelectorAll('button'))
        .find((button) => button.textContent === 'Try again')
        ?.click(),
    )
    expect(container.querySelector('img')).not.toBeNull()
    expect(container.querySelector('img')).not.toBe(failed)
    expect(container.querySelector('[role="alert"]')).toBeNull()
  })

  it('drops the preview and code when the URL or project changes', () => {
    render()
    submit(photo)
    loadPreview(800, 533)
    fill('Image URL', `${photo}&new=1`)
    expect(container.querySelector('img, pre')).toBeNull()
    submit(photo)
    render({ id: 'another-project' })
    expect(container.querySelector('img')).toBeNull()
    expect(container.querySelector('input')?.value).toBe('')
  })

  it('reports blocked clipboard access', async () => {
    vi.stubGlobal('navigator', {
      clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
    })
    render()
    submit(photo)
    loadPreview(800, 533)
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('[aria-label="Copy Responsive HTML"]')
        ?.click(),
    )
    expect(container.textContent).toContain('Copying is blocked')
  })
})

describe('signed projects', () => {
  it.each([
    { cloud: true, ttl: 300 },
    { cloud: false, ttl: null },
  ])('never previews and provides a signable source and URL: %o', ({
    cloud,
    ttl,
  }) => {
    mocks.context = { cloud, orgRole: 'owner' }
    render({ requireSignedUrls: true, signedUrlTtlSeconds: ttl })
    submit(photo)
    expect(container.querySelector('img')).toBeNull()
    const code = container.querySelector('pre')?.textContent ?? ''
    expect(code).toContain(`const source = ${JSON.stringify(photo)}`)
    expect(code).toContain('const widths = [400, 800, 1200, 1600]')
    expect(code).toContain(
      'export function getImage() {\n  const urls = widths.map(',
    )
    expect(code).toContain('  return {\n    src: urls[1]')
    expect(container.textContent).toContain('getImage()')
    if (ttl) {
      expect(container.textContent).toContain('each server render')
      expect(code.indexOf('Date.now()')).toBeGreaterThan(
        code.indexOf('export function getImage()'),
      )
    }
    expect(code).toContain(
      'signTransformUrl(url, process.env.KEENPIX_SIGNING_SECRET',
    )
    expect(code).toContain(
      'keyVersion: Number(process.env.KEENPIX_SIGNING_KEY_VERSION)',
    )
    expect(
      code.includes('signatureParams: { project: "synthetic-project" }'),
    ).toBe(cloud)
    expect(code.includes('expiresAt: Date.now() + 300 * 1000')).toBe(
      Boolean(ttl),
    )
    const base = JSON.parse(
      code.split('const url = new URL(')[1].split(')\n')[0],
    )
    for (const width of [400, 800, 1200, 1600]) {
      const candidate = new URL(base)
      candidate.searchParams.set('w', String(width))
      const url = signTransformUrl(candidate, 'synthetic-secret', {
        src: photo,
        keyVersion: 3,
        expiresAt: ttl ? Date.now() + ttl * 1000 : undefined,
        signatureParams: cloud ? { project: project.id } : undefined,
      })
      const params = new URL(url).searchParams
      expect(params.has('project')).toBe(!cloud)
      // The managed edge adds the project from the path before verification.
      params.set('project', 'synthetic-project')
      expect(
        verifyTransformSignature('synthetic-secret', photo, params, {
          keyVersion: 3,
          maxTtlSeconds: ttl,
          requireExpiration: Boolean(ttl),
        }),
      ).toBe(true)
    }
  })
})
