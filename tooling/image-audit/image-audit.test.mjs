import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
import {
  compareBaseline,
  emptyBaseline,
  readBaseline,
  updateBaseline,
} from './baseline.mjs'
import { compareLighthouseRuns, readLighthouseRun } from './lighthouse.mjs'
import { parseSrcset } from './parse-srcset.mjs'

const cappedWidthPattern = /1280w requests 800px/
const humanFindingPattern = /WARNING missing-transform-size \(image 1, line 1\)/
const fingerprintPattern = /^[0-9a-f]{16}$/
const newFindingPattern = /missing-sizes \(image 2, line 1\) \[new\]/
const newSummaryPattern = /1 new \(1 warnings\), 1 recurring, 0 fixed/
const fixedPattern = /FIXED WARNING missing-sizes/
const lighthouseHeaderPattern = /Lighthouse comparison: mobile, same final URL/
const lighthouseSavingsPattern =
  /Image delivery estimated savings: 100000 -> 130000 bytes \(\+30000\), no limit set/
const lighthouseFailedPattern =
  /Lab LCP: 2500 -> 2700 ms \(\+200\), limit \+100 ms, FAILED/
const lighthouseMissingPattern =
  /Lab LCP: not in the before report, not compared/
const missingNotZeroPattern = /not treated as zero/
const deviceMismatchPattern = /different devices \(mobile and desktop\)/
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

const signedSource = (path, token) =>
  `https://cdn.example.com/private/${path}.jpg?token=${token}`
// Missing sizes is a warning tied to the image, not to its position.
const unsized = (path, token = 'one') =>
  `<img width="1280" height="720" srcset="${srcset({}, signedSource(path, token))}">`

test('fingerprints follow the image, not its line, position, or query', () => {
  const [first] = auditHtml(unsized('hero')).findings
  const [moved] = auditHtml(
    `\n\n<p>Intro</p>${image()}\n${unsized('hero', 'rotated')}`,
  ).findings
  const [other] = auditHtml(unsized('team')).findings
  assert.equal(first.code, 'missing-sizes')
  assert.match(first.fingerprint, fingerprintPattern)
  assert.equal(moved.fingerprint, first.fingerprint)
  assert.notEqual(moved.line, first.line)
  assert.notEqual(other.fingerprint, first.fingerprint)
})

test('an accepted info finding cannot silence a warning', () => {
  const findings = auditHtml(unsized('hero')).findings
  const accepted = findings.map((finding) => ({ ...finding, severity: 'info' }))
  const baseline = updateBaseline(emptyBaseline(), 'home', accepted)
  assert.equal(
    compareBaseline(baseline, 'home', findings).comparison.newWarnings,
    1,
  )
})

test('baseline page names work even when they match object properties', () => {
  const findings = auditHtml(unsized('hero')).findings
  const baseline = updateBaseline(emptyBaseline(), '__proto__', findings)
  const page = readBaseline(JSON.parse(JSON.stringify(baseline)))
  assert.deepEqual(page, baseline)
  assert.equal(
    compareBaseline(page, 'index', findings).comparison.newWarnings,
    1,
  )
})

test('baseline comparison counts duplicates and fixed issues', () => {
  const accepted = auditHtml(unsized('hero') + unsized('team')).findings
  const baseline = updateBaseline(emptyBaseline(), 'home', accepted)
  assert.deepEqual(readBaseline(JSON.parse(JSON.stringify(baseline))), baseline)
  assert.equal(readBaseline({ ...baseline, version: 2 }), undefined)

  const current = auditHtml(unsized('hero').repeat(2)).findings
  const { comparison, statuses } = compareBaseline(baseline, 'home', current)
  assert.deepEqual(statuses, ['recurring', 'new'])
  assert.equal(comparison.newWarnings, 1)
  assert.equal(comparison.fixed, 1)
  assert.equal(comparison.fixedIssues[0].code, 'missing-sizes')

  const elsewhere = compareBaseline(baseline, 'about', current)
  assert.equal(elsewhere.comparison.pageInBaseline, false)
  assert.equal(elsewhere.comparison.new, 2)
})

test('CLI accepts a baseline and blocks a new problem in CI', () => {
  const directory = mkdtempSync(join(tmpdir(), 'keenpix-image-audit-'))
  const secret = 'do-not-store'
  const run = (...args) =>
    spawnSync(process.execPath, [cliPath, ...args], {
      cwd: directory,
      encoding: 'utf8',
    })
  const page = (html) => writeFileSync(join(directory, 'home.html'), html)
  const check = (...args) =>
    run('home.html', '--baseline', 'baseline.json', '--fail-on-new', ...args)
  try {
    writeFileSync(
      join(directory, 'baseline.json'),
      JSON.stringify({
        pages: {
          'other.html': {
            issues: [
              {
                code: 'missing-sizes',
                count: 1,
                fingerprint: '0123456789abcdef',
                severity: 'warning',
              },
            ],
          },
        },
        version: 1,
      }),
    )
    page(unsized('hero', secret))
    const accept = run('home.html', '--write-baseline', 'baseline.json')
    assert.equal(accept.status, 0)
    const stored = readFileSync(join(directory, 'baseline.json'), 'utf8')
    const baseline = JSON.parse(stored)
    assert.deepEqual(Object.keys(baseline.pages), ['home.html', 'other.html'])
    assert.equal(baseline.pages['home.html'].issues[0].code, 'missing-sizes')

    // Moving markup and rotating a signed URL keeps the build green.
    page(`<main>\n\n${image()}${unsized('hero', `${secret}-2`)}</main>`)
    const accepted = check('--format', 'json')
    assert.equal(accepted.status, 0)
    const acceptedReport = JSON.parse(accepted.stdout)
    assert.equal(acceptedReport.baseline.recurring, 1)
    assert.equal(acceptedReport.findings[0].status, 'recurring')

    // A new problem fails, even while the accepted one remains.
    page(unsized('hero', secret) + unsized('team', secret))
    const blocked = check('--format', 'json')
    const human = check()
    assert.equal(blocked.status, 1)
    assert.equal(human.status, 1)
    const report = JSON.parse(blocked.stdout)
    assert.equal(report.baseline.newWarnings, 1)
    assert.deepEqual(
      report.findings.map(({ status }) => status),
      ['recurring', 'new'],
    )
    assert.match(human.stdout, newFindingPattern)
    assert.match(human.stdout, newSummaryPattern)

    // Fixing the accepted problem passes and reports it as fixed.
    page(image())
    const fixed = check()
    assert.equal(fixed.status, 0)
    assert.match(fixed.stdout, fixedPattern)

    // Without --fail-on-new, a baseline only reports.
    page(unsized('team', secret))
    assert.equal(run('home.html', '--baseline', 'baseline.json').status, 0)

    // An unknown page has no accepted findings.
    assert.equal(check('--page', 'new-page').status, 1)

    writeFileSync(join(directory, 'broken.json'), `{"pages": "${secret}"}`)
    const invalid = [
      run('home.html', '--fail-on-new'),
      run('home.html', '--baseline', 'missing.json'),
      run('home.html', '--baseline', 'broken.json'),
      run('home.html', '--baseline', 'baseline.json', '--page', '?token=1'),
      run('home.html', '--write-baseline', 'broken.json'),
    ]
    for (const result of invalid) {
      assert.equal(result.status, 2)
      assert.equal(result.stdout, '')
    }
    assert.equal(
      readFileSync(join(directory, 'broken.json'), 'utf8'),
      `{"pages": "${secret}"}`,
    )

    for (const output of [
      stored,
      accepted.stdout,
      blocked.stdout,
      human.stdout,
      fixed.stdout,
      ...invalid.map(({ stderr }) => stderr),
    ]) {
      assert.ok(!output.includes(secret))
      assert.ok(!output.includes('example.com'))
      assert.ok(!output.includes('<img'))
    }
  } finally {
    rmSync(directory, { force: true, recursive: true })
  }
})

const lighthouseReport = ({
  device = 'mobile',
  finalUrl = 'https://example.com/private?token=do-not-print',
  lcp = 2500.4,
  lighthouseVersion = '12.8.0',
  throttlingMethod = 'simulate',
  savings = [{ wastedBytes: 60_000 }, { wastedBytes: 40_000 }],
  wrap = false,
} = {}) => {
  const audits = {}
  if (lcp !== null) {
    audits['largest-contentful-paint'] = {
      numericValue: lcp,
      scoreDisplayMode: 'numeric',
    }
  }
  if (savings !== null) {
    audits['image-delivery-insight'] = {
      details: { items: savings, type: 'table' },
      scoreDisplayMode: 'metricSavings',
    }
  }
  const report = {
    audits,
    configSettings: { formFactor: device, throttlingMethod },
    finalDisplayedUrl: finalUrl,
    lighthouseVersion,
  }
  return wrap ? { id: finalUrl, lighthouseResult: report } : report
}

test('reads Lighthouse runs without turning missing data into zero', () => {
  const run = readLighthouseRun(lighthouseReport({ wrap: true }))
  assert.equal(run.device, 'mobile')
  assert.equal(run.lcpMs, 2500)
  assert.equal(run.wastedBytes, 100_000)
  assert.equal(readLighthouseRun({ audits: {} }), undefined)

  const empty = readLighthouseRun(lighthouseReport({ savings: [] }))
  assert.equal(empty.wastedBytes, 0)
  for (const savings of [null, [{ url: 'a' }], [{ wastedBytes: -1 }]]) {
    assert.equal(
      readLighthouseRun(lighthouseReport({ savings })).wastedBytes,
      undefined,
    )
  }
  const failedAudit = lighthouseReport()
  failedAudit.audits['image-delivery-insight'].scoreDisplayMode = 'error'
  failedAudit.audits['largest-contentful-paint'].scoreDisplayMode =
    'notApplicable'
  assert.equal(readLighthouseRun(failedAudit).wastedBytes, undefined)
  assert.equal(readLighthouseRun(failedAudit).lcpMs, undefined)

  const compared = compareLighthouseRuns(
    readLighthouseRun(lighthouseReport({ savings: null })),
    readLighthouseRun(lighthouseReport({ lcp: 2600 })),
    { lcpMs: 50 },
  )
  assert.deepEqual(compared.metrics.imageDeliveryWastedBytes, {
    after: 100_000,
    before: null,
    change: null,
    maxIncrease: null,
    status: 'unavailable',
  })
  assert.equal(compared.metrics.lcpMs.change, 100)
  assert.equal(compared.metrics.lcpMs.status, 'failed')
})

test('CLI compares two Lighthouse runs with explicit limits', () => {
  const directory = mkdtempSync(join(tmpdir(), 'keenpix-lighthouse-'))
  const secret = 'do-not-print'
  const save = (name, options) =>
    writeFileSync(
      join(directory, name),
      JSON.stringify(lighthouseReport(options)),
    )
  const run = (...args) =>
    spawnSync(process.execPath, [cliPath, ...args], {
      cwd: directory,
      encoding: 'utf8',
    })
  const compare = (before, after, ...args) =>
    run('--lighthouse-before', before, '--lighthouse-after', after, ...args)
  try {
    save('before.json', {})
    save('after.json', {
      lcp: 2700,
      savings: [{ wastedBytes: 130_000 }],
      wrap: true,
    })
    save('desktop.json', { device: 'desktop' })
    save('other-url.json', { finalUrl: `https://example.com/${secret}/other` })
    save('no-lcp.json', { lcp: null })
    save('other-version.json', { lighthouseVersion: '13.9.1' })
    save('other-throttling.json', { throttlingMethod: 'devtools' })
    save('invalid-url.json', { finalUrl: 'about:blank' })
    writeFileSync(join(directory, 'html.json'), `{"note": "${secret}"}`)

    const report = compare('before.json', 'after.json')
    assert.equal(report.status, 0)
    assert.match(report.stdout, lighthouseHeaderPattern)
    assert.match(report.stdout, lighthouseSavingsPattern)

    const passed = compare(
      'before.json',
      'after.json',
      '--max-wasted-bytes-increase',
      '30000',
      '--format',
      'json',
    )
    assert.equal(passed.status, 0)
    const json = JSON.parse(passed.stdout)
    assert.equal(json.device, 'mobile')
    assert.equal(json.metrics.imageDeliveryWastedBytes.status, 'passed')
    assert.equal(json.metrics.lcpMs.status, 'not-checked')

    const failed = compare(
      'before.json',
      'after.json',
      '--max-lcp-increase-ms',
      '100',
    )
    assert.equal(failed.status, 1)
    assert.match(failed.stdout, lighthouseFailedPattern)

    // A missing metric is reported, and fails only when a limit needs it.
    const missing = compare('no-lcp.json', 'after.json')
    assert.equal(missing.status, 0)
    assert.match(missing.stdout, lighthouseMissingPattern)

    const invalid = [
      compare('no-lcp.json', 'after.json', '--max-lcp-increase-ms', '0'),
      compare('before.json', 'desktop.json'),
      compare('before.json', 'other-url.json'),
      compare('before.json', 'other-version.json'),
      compare('before.json', 'other-throttling.json'),
      compare('invalid-url.json', 'invalid-url.json'),
      compare('before.json', 'html.json'),
      compare('before.json', 'missing.json'),
      compare('before.json', `https://example.com/?token=${secret}`),
      compare('before.json', 'after.json', '--max-lcp-increase-ms', '-1'),
      compare('before.json', 'after.json', '--baseline', 'baseline.json'),
      run('--lighthouse-before', 'before.json'),
      run('page.html', '--max-lcp-increase-ms', '100'),
    ]
    for (const result of invalid) {
      assert.equal(result.status, 2)
      assert.equal(result.stdout, '')
    }
    assert.match(invalid[0].stderr, missingNotZeroPattern)
    assert.match(invalid[1].stderr, deviceMismatchPattern)

    for (const result of [report, passed, failed, missing, ...invalid]) {
      const output = `${result.stdout}${result.stderr}`
      assert.ok(!output.includes(secret))
      assert.ok(!output.includes('example.com'))
      assert.ok(!output.includes('.json'))
    }
  } finally {
    rmSync(directory, { force: true, recursive: true })
  }
})
