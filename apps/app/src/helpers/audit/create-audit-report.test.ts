import { describe, expect, it } from 'vitest'
import { createAuditReport } from './create-audit-report'
import { readImageAudit } from './read-image-audit'

function createAudit(urls: string[], reason = 'Resize') {
  return readImageAudit({
    finalDisplayedUrl: 'https://shop.example.org/reset/PAGE-SECRET?key=SECRET',
    audits: {
      'largest-contentful-paint': { numericValue: 1850 },
      'image-delivery-insight': {
        details: {
          items: urls.map((url) => ({
            url,
            totalBytes: 40_960,
            wastedBytes: 20_480,
            subItems: { items: [{ reason }] },
          })),
        },
      },
    },
  })
}

describe('audit report', () => {
  it('keeps plain file names and drops every other part of the URL', () => {
    const report = createAuditReport(
      [
        {
          label: 'Mobile',
          audit: createAudit(
            [
              'https://user:SECRET@cdn.example.org/SECRET/car.jpg?token=SECRET#SECRET',
              'https://cdn.example.org/img/https%3A%2F%2Fu%3ASECRET%40h.example%2Fvan.png%253Fsig%3DSECRET',
              'https://cdn.example.org/a%26token%3DSECRET.jpg',
              'https://cdn.example.org/t/SECRET',
              'data:image/png;base64,SECRET',
            ],
            'Too large, see https://cdn.example.org/car.jpg?token=SECRET\n# [x](y)',
          ),
        },
      ],
      '2026-12-19',
    )
    expect(report).not.toContain('SECRET')
    expect(report).toContain(
      '- [ ] #1 `car.jpg` on cdn.example.org: save up to an estimated 20.0 KB of 40.0 KB',
    )
    expect(report).toContain('#2 `van.png` on cdn.example.org')
    expect(report).toContain('#3 Image on cdn.example.org (path hidden)')
    expect(report).toContain('#4 Image on cdn.example.org (path hidden)')
    expect(report).toContain('#5 Embedded image')
    expect(report).toContain(
      '  - Too large, see (URL removed) \\# \\[x\\](y)\n',
    )
    expect(report).toContain('- Measured page LCP (lab): 1.85 s')
    expect(report).not.toContain('do not add their savings')
  })

  it('keeps device totals separate and names an unfinished device', () => {
    const audit = createAudit(['https://cdn.example.org/car.jpg'])
    const both = createAuditReport(
      [
        { label: 'Mobile', audit },
        { label: 'Desktop', audit },
      ],
      '2026-12-19',
    )
    expect(both.match(/Estimated image savings: 20\.0 KB/g)).toHaveLength(2)
    expect(both).not.toContain('Estimated image savings: 40.0 KB')
    expect(both).toContain('do not add their savings')

    expect(
      createAuditReport(
        [{ label: 'Mobile', audit }, { label: 'Desktop' }],
        '2026-12-19',
      ),
    ).toContain('## Desktop\n\nThis audit did not finish')
  })

  it('says how many flagged images it leaves out', () => {
    const report = createAuditReport(
      [
        {
          label: 'Mobile',
          audit: createAudit(
            Array.from({ length: 30 }, (_, i) => `https://a.example/${i}.jpg`),
          ),
        },
      ],
      '2026-12-19',
    )
    expect(report.match(/- \[ \]/g)).toHaveLength(25)
    expect(report).toContain('5 more flagged images are not listed.')
  })
})
