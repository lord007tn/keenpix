import { describe, expect, it } from 'vitest'
import { readImageAudit } from './read-image-audit'

const report = {
  finalDisplayedUrl: 'https://example.org/results?secret=abc',
  configSettings: { formFactor: 'mobile' },
  audits: {
    'largest-contentful-paint': { numericValue: 1850 },
    'image-delivery-insight': {
      details: {
        items: [
          {
            url: 'data:image/png;base64,private',
            totalBytes: 20_000,
            wastedBytes: 3000,
          },
          {
            url: 'https://user:pwd@example.org/car.jpg?token=abc',
            totalBytes: 86_000,
            wastedBytes: 23_000,
            subItems: { items: [{ reason: 'Resize', wastedBytes: 10_000 }] },
          },
        ],
      },
    },
  },
}
describe('image audit', () => {
  it('ranks opportunity rows and excludes credentials, query strings, inline data and duplicate reason estimates', () => {
    const { audit } = readImageAudit(report)
    expect(audit).toEqual({
      host: 'example.org',
      device: 'mobile',
      lcp: 1850,
      savings: 26_000,
      images: [
        {
          index: 1,
          name: 'example.org/car.jpg',
          bytes: 86_000,
          savings: 23_000,
          reasons: ['Resize'],
        },
        {
          index: 0,
          name: 'Embedded image',
          bytes: 20_000,
          savings: 3000,
          reasons: [],
        },
      ],
    })
    expect(readImageAudit({ lighthouseResult: report }).audit).toEqual(audit)
  })
  it('distinguishes empty results from missing or failed measurements', () => {
    const empty = {
      ...report,
      audits: { 'image-delivery-insight': { details: { items: [] } } },
    }
    expect(readImageAudit(empty).audit.images).toHaveLength(0)
    for (const data of [
      {},
      null,
      { ...report, runtimeError: { code: 'FAILED' } },
      {
        ...report,
        audits: { 'image-delivery-insight': { scoreDisplayMode: 'error' } },
      },
    ]) {
      expect(() => readImageAudit(data)).toThrow()
    }
  })
})
