import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  buildImageUrl,
  buildSrcSet,
  createManagedKeenpixConfig,
} from '../../packages/frameworks/core/src/index.ts'
import { auditHtml } from './audit.mjs'
import { parseSrcset } from './parse-srcset.mjs'

const cappedWidthPattern = /1280w requests 800px/
const humanFindingPattern = /WARNING missing-transform-size \(image 1, line 1\)/
const selectorErrorPattern = /--lcp is not a valid CSS selector/
const cliPath = fileURLToPath(new URL('./cli.mjs', import.meta.url))
const config = createManagedKeenpixConfig('project_1')
const source = 'https://cdn.example.com/hero.jpg'
const widths = [640, 1280]
const prewarm = {
  formats: ['avif', 'webp'],
  quality: 75,
  sources: [source],
  widths,
}
const project = { defaultQuality: 75, id: 'project_1' }

const escapeAttribute = (value) => value.replaceAll('&', '&amp;')
const srcset = (transform, sourceUrl = source) =>
  escapeAttribute(buildSrcSet(config, sourceUrl, widths, transform))
const url = (transform) =>
  escapeAttribute(buildImageUrl(config, source, transform))
const image = (attributes = '', transform = {}) =>
  `<img width="1280" height="720" sizes="100vw" srcset="${srcset(transform)}" ${attributes}>`
const codes = (html, options) =>
  auditHtml(html, options).findings.map(({ code }) => code)

test('parses source commas, separators, and invalid descriptors', () => {
  assert.deepEqual(parseSrcset('/a,b.jpg 640w, /c.jpg 1280w').candidates, [
    { url: '/a,b.jpg', width: 640 },
    { url: '/c.jpg', width: 1280 },
  ])
  assert.equal(parseSrcset('/a.jpg, /b.jpg 1.5x').candidates.length, 2)
  assert.equal(parseSrcset('/a.jpg 640px, /b.jpg 1w 2x').invalidCount, 2)
})

test('accepts a responsive image that matches its prewarm settings', () => {
  assert.deepEqual(codes(image(), { prewarm, project }), [])
})

test('audits src only when the browser needs it as the 1x source', () => {
  const fallback = url({})
  const small = url({ width: 640 })
  const large = url({ width: 1280 })
  const tag = (set) =>
    `<img width="640" height="360" src="${fallback}" srcset="${set}">`
  for (const descriptor of [' 1x', ' 1.0x', '']) {
    assert.deepEqual(codes(tag(`${small}${descriptor}, ${large} 2x`)), [])
  }
  assert.deepEqual(codes(tag(`${large} 2x`)), ['missing-transform-size'])
  assert.deepEqual(codes(image(`src="${fallback}"`)), [])
})

test('uses the project quality when a URL omits q', () => {
  assert.deepEqual(
    codes(image(), { prewarm, project: { defaultQuality: 82 } }),
    ['prewarm-options-mismatch'],
  )
  assert.deepEqual(codes(image(), { prewarm }), ['prewarm-default-unknown'])
  assert.deepEqual(
    codes(image(), { prewarm: { ...prewarm, quality: undefined } }),
    [],
  )
})

test('reports width, format, and option mismatches separately', () => {
  assert.deepEqual(
    codes(image('', { blur: 4, quality: 60 }), {
      prewarm: { ...prewarm, formats: ['avif'], widths: [320, 640] },
      project,
    }),
    [
      'prewarm-width-missing',
      'prewarm-format-missing',
      'prewarm-options-mismatch',
      'prewarm-width-unused',
    ],
  )
})

test('follows disabled auto-format and the project width cap', () => {
  const report = auditHtml(image(), {
    prewarm: { ...prewarm, formats: ['jpeg'] },
    project: { ...project, autoFormat: false, maxWidth: 800 },
  })
  assert.deepEqual(
    report.findings.map(({ code }) => code),
    ['srcset-width-mismatch'],
  )
  assert.match(report.findings[0].message, cappedWidthPattern)
})

test('does not pass when prewarm sources match no image', () => {
  assert.deepEqual(
    codes(image(), {
      prewarm: { ...prewarm, sources: ['https://cdn.example.com/other.jpg'] },
      project,
    }),
    ['prewarm-source-missing', 'prewarm-no-match'],
  )
  assert.deepEqual(codes(image(), { prewarm, project: { id: 'other' } }), [
    'prewarm-other-project',
    'prewarm-no-match',
  ])
})

test('finds sizing and format mistakes', () => {
  assert.deepEqual(codes(`<img width="1" height="1" srcset="${srcset()}">`), [
    'missing-sizes',
  ])
  assert.deepEqual(
    codes(`<img width="1" height="1" sizes="auto" srcset="${srcset()}">`),
    ['auto-sizes-not-lazy'],
  )
  assert.deepEqual(
    codes(`<img width="1" height="1" src="${url({ format: 'jpg' })}">`),
    ['missing-transform-size', 'invalid-format'],
  )
  assert.deepEqual(
    codes(
      `<picture><source type="image/avif" sizes="100vw" srcset="${srcset({ format: 'webp' })}"><img width="1" height="1" src="/fallback.jpg"></picture>`,
    ),
    ['source-type-mismatch'],
  )
})

test('finds priority and main image mistakes', () => {
  assert.deepEqual(
    codes(image('class="hero" loading="lazy" fetchpriority="high"'), {
      lcpSelector: '.hero',
    }),
    ['priority-conflict', 'lcp-lazy'],
  )
  assert.deepEqual(codes(image().repeat(3)), [])
  assert.deepEqual(codes(image('fetchpriority="high"').repeat(3)), [
    'too-many-high-priority',
  ])
  assert.deepEqual(codes(image(), { lcpSelector: '.missing' }), [
    'lcp-not-found',
  ])
})

test('compares image preloads with rendered images', () => {
  const preload = (attributes) =>
    `<link rel="preload" as="image" ${attributes}>`
  assert.deepEqual(
    codes(preload(`imagesrcset="${srcset()}" imagesizes="100vw"`) + image()),
    [],
  )
  assert.deepEqual(
    codes(preload(`imagesrcset="${srcset()}" imagesizes="50vw"`) + image()),
    ['preload-sizes-mismatch'],
  )
  assert.deepEqual(
    codes(preload(`href="${url({ width: 640 })}"`) + image('loading="lazy"')),
    ['preload-lazy-conflict', 'preload-not-responsive'],
  )
  assert.deepEqual(codes(preload(`href="${url({ width: 320 })}"`) + image()), [
    'preload-unused',
  ])
})

test('compares the entire responsive preload with a single image regardless of order', () => {
  const small = url({ width: 640 })
  const large = url({ width: 1280 })
  const preload = (set) =>
    `<link rel="preload" as="image" imagesrcset="${set}" imagesizes="100vw">`
  const reversed = preload(`${large} 1280w, ${small} 640w`)
  assert.deepEqual(codes(reversed + image()), [])
  for (const set of [
    `${small} 640w, ${url({ width: 1280, quality: 65 })} 1280w`,
    `${small} 640w, ${large} 1440w`,
    `${small} 640w`,
    `${small} 640w, /other.jpg 1280w`,
  ]) {
    assert.deepEqual(codes(preload(set) + image()), ['preload-srcset-mismatch'])
  }
  const partial = `<img width="640" height="360" sizes="100vw" srcset="${small} 640w">`
  assert.deepEqual(codes(reversed + partial + image('loading="lazy"')), [
    'preload-lazy-conflict',
  ])
  const density = `<img width="640" height="360" src="${small}" srcset="${large} 2x">`
  assert.deepEqual(codes(preload(`${small}, ${large} 2x`) + density), [])
  assert.deepEqual(codes(preload(`${small} 1x, ${large} 3x`) + density), [
    'preload-srcset-mismatch',
  ])
  assert.deepEqual(
    codes(
      `<link rel="preload" as="image" href="${small}" imagesrcset="${large} 2x">` +
        density,
    ),
    [],
  )
})

test('recognizes self-hosted, query, relative, and custom-domain URLs', () => {
  const attributes = 'width="1" height="1"'
  for (const src of [
    `https://images.example.com/img/${source}?project=project_1&w=640`,
    `/img/?url=${encodeURIComponent(source)}&project=project_1&w=640`,
  ]) {
    assert.deepEqual(
      codes(`<img ${attributes} src="${escapeAttribute(src)}">`, {
        prewarm: { ...prewarm, widths: [640] },
        project,
      }),
      [],
    )
  }
  const custom = `<img ${attributes} src="https://images.example.com/img/a.jpg?w=640">`
  assert.deepEqual(codes(custom), ['no-keenpix-images'])
  assert.deepEqual(codes(custom, { hosts: ['images.example.com'] }), [])
})

test('CLI reports exit codes without exposing input values', () => {
  const directory = mkdtempSync(join(tmpdir(), 'keenpix-image-audit-'))
  const secret = 'do-not-print'
  const run = (...args) =>
    spawnSync(process.execPath, [cliPath, ...args], {
      cwd: directory,
      encoding: 'utf8',
    })
  try {
    const signedUrl = `https://img.example.com/img/https%3A%2F%2Fcdn.example.com%2F${secret}.jpg%3Ftoken%3D${secret}?project=${secret}&amp;fmt=${secret}&amp;sig=${secret}`
    writeFileSync(
      join(directory, 'page.html'),
      `<style>${secret} {{{</style><img src="${signedUrl}">`,
    )
    writeFileSync(join(directory, 'bad.json'), `{"sources": ${secret}}`)
    writeFileSync(
      join(directory, 'prewarm.json'),
      JSON.stringify({ sources: [`https://cdn.example.com/${secret}.jpg`] }),
    )

    const human = run('page.html', '--prewarm', 'prewarm.json')
    const strict = run('page.html', '--strict', '--format', 'json')
    const badJson = run('page.html', '--prewarm', 'bad.json')
    const remote = run(`https://example.com/?token=${secret}`)
    const badFlag = run(`--${secret}`)
    const badSelector = run('page.html', '--lcp', `${secret}[!`)

    assert.equal(human.status, 0)
    assert.match(human.stdout, humanFindingPattern)
    assert.equal(strict.status, 1)
    assert.equal(JSON.parse(strict.stdout).summary.warnings, 2)
    for (const result of [badJson, remote, badFlag, badSelector]) {
      assert.equal(result.status, 2)
      assert.equal(result.stdout, '')
    }
    assert.match(badSelector.stderr, selectorErrorPattern)
    for (const result of [
      human,
      strict,
      badJson,
      remote,
      badFlag,
      badSelector,
    ]) {
      assert.ok(!`${result.stdout}${result.stderr}`.includes(secret))
      assert.ok(!`${result.stdout}${result.stderr}`.includes('example.com'))
    }
  } finally {
    rmSync(directory, { force: true, recursive: true })
  }
})
