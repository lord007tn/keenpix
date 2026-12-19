import { describe, expect, it } from 'vitest'
import {
  buildImageUrl,
  buildSrcSet,
  canonicalSignaturePayload,
  createImageAttributes,
  createManagedKeenpixConfig,
  createResponsiveImage,
} from './index'

const config = {
  baseUrl: 'https://keenpix.example.com/',
  projectId: 'project_1',
}

describe('createResponsiveImage', () => {
  const photo = {
    src: 'https://assets.example/room.jpg',
    alt: 'Room',
    width: 2400,
    height: 1600,
  }

  it('keeps priority preloads identical to the image and avoids double DPR scaling', () => {
    const sizes = '(min-width: 768px) 50vw, 100vw'
    const { img, preload } = createResponsiveImage(
      createManagedKeenpixConfig('hotel'),
      {
        ...photo,
        preset: 'hero',
        priority: true,
        sizes,
        maxWidth: 1320,
      },
    )
    expect(img).toMatchObject({
      width: 1320,
      height: 880,
      sizes,
      loading: 'eager',
      fetchpriority: 'high',
    })
    expect(preload).toEqual({
      as: 'image',
      href: img.src,
      imagesizes: sizes,
      imagesrcset: img.srcset,
      rel: 'preload',
    })
    for (const candidate of img.srcset.split(', ')) {
      const [href, descriptor] = candidate.split(' ')
      const url = new URL(href)
      expect(url.pathname.startsWith('/p/hotel/img/')).toBe(true)
      expect(url.searchParams.get('dpr')).toBe('1')
      expect(url.searchParams.has('h')).toBe(false)
      expect(url.searchParams.has('q')).toBe(false)
      expect(descriptor).toBe(`${url.searchParams.get('w')}w`)
      expect(Number(url.searchParams.get('w'))).toBeLessThanOrEqual(1320)
    }
    expect(img.srcset.endsWith(' 1320w')).toBe(true)
  })

  it('avoids enlarging small originals and keeps explicit quality', () => {
    const { img, preload } = createResponsiveImage(config, {
      ...photo,
      width: 40,
      height: 50,
      preset: 'thumbnail',
      quality: 90,
    })
    expect(img.srcset).toBe(`${img.src} 40w`)
    expect(new URL(img.src).searchParams.get('q')).toBe('90')
    expect(img).toMatchObject({
      width: 40,
      height: 50,
      loading: 'lazy',
      fetchpriority: 'auto',
    })
    expect(preload).toBeUndefined()
  })

  it('bounds card candidates independently of original photo size', () => {
    const { img } = createResponsiveImage(config, { ...photo, preset: 'card' })
    expect(img.srcset.endsWith(' 960w')).toBe(true)
    expect(img.sizes).toBe('(max-width: 480px) 100vw, 480px')
    expect(img.srcset).toContain(`${img.src} 480w`)
  })

  it.each([
    { width: 0 },
    { height: Number.NaN },
    { maxWidth: -1 },
    { quality: 29 },
  ])('rejects invalid constraints %o', (invalid) => {
    expect(() =>
      createResponsiveImage(config, { ...photo, preset: 'card', ...invalid }),
    ).toThrow(RangeError)
  })
})

describe('buildImageUrl', () => {
  it('builds the self-hosted path form', () => {
    expect(
      buildImageUrl(config, 'https://cdn.example.com/hero.jpg', {
        format: 'webp',
        quality: 75,
        width: 1200,
      }),
    ).toBe(
      'https://keenpix.example.com/img/https%3A%2F%2Fcdn.example.com%2Fhero.jpg?project=project_1&fmt=webp&q=75&w=1200',
    )
  })

  it('builds managed project paths without a project query', () => {
    expect(
      buildImageUrl(
        createManagedKeenpixConfig('project_1'),
        'https://cdn.example.com/hero.jpg',
        { width: 640 },
      ),
    ).toBe(
      'https://cdn.keenpix.com/p/project_1/img/https%3A%2F%2Fcdn.example.com%2Fhero.jpg?w=640',
    )
  })

  it('rejects the application hostname as a managed delivery base', () => {
    expect(() =>
      buildImageUrl(
        { baseUrl: 'https://keenpix.com', projectId: 'project_1' },
        'https://cdn.example.com/hero.jpg',
      ),
    ).toThrow(
      'Managed Keenpix delivery requires createManagedKeenpixConfig(projectId).',
    )
  })

  it('normalizes a leading source slash in path mode', () => {
    expect(buildImageUrl(config, '/uploads/hero.jpg')).toBe(
      'https://keenpix.example.com/img/uploads%2Fhero.jpg?project=project_1',
    )
  })

  it('emits automatic Client Hint transform modes for every adapter', () => {
    expect(
      buildImageUrl(config, 'https://cdn.example.com/hero.jpg', {
        dpr: 'auto',
        width: 'auto',
      }),
    ).toContain('dpr=auto&w=auto')
  })
})

it('builds sorted, unique width candidates', () => {
  expect(
    buildSrcSet(config, 'https://cdn.example.com/a.jpg', [1280, 640, 640]),
  ).toBe(
    'https://keenpix.example.com/img/https%3A%2F%2Fcdn.example.com%2Fa.jpg?project=project_1&w=640 640w, https://keenpix.example.com/img/https%3A%2F%2Fcdn.example.com%2Fa.jpg?project=project_1&w=1280 1280w',
  )
})

it('preserves the display aspect ratio across responsive candidates', () => {
  expect(
    createImageAttributes(config, {
      alt: 'Hero',
      height: 600,
      src: 'https://cdn.example.com/a.jpg',
      width: 1200,
      widths: [400, 800],
    }).srcSet,
  ).toBe(
    'https://keenpix.example.com/img/https%3A%2F%2Fcdn.example.com%2Fa.jpg?project=project_1&h=200&w=400 400w, https://keenpix.example.com/img/https%3A%2F%2Fcdn.example.com%2Fa.jpg?project=project_1&h=400&w=800 800w',
  )
})

it('canonicalizes signature parameters independently of insertion order', () => {
  const params = new URLSearchParams('w=800&project=p1&sig=ignored&q=75')
  expect(
    canonicalSignaturePayload('https://cdn.example.com/a.jpg', params),
  ).toBe('https://cdn.example.com/a.jpg\nproject=p1&q=75&w=800')
})
