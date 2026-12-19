import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { DeliveryAdvice } from './delivery-advice'

vi.mock('@tanstack/react-router', () => ({
  Link: ({ search }: { search: unknown }) => JSON.stringify(search),
}))
const baseline = {
  search: { project: 'gallery', range: '24h' },
  summary: { failedRequests: 0, successfulDeliveries: 100 },
  kpis: {
    p95: { value: 500, prev: 400 },
    requests: { value: 100, prev: 100 },
    hitRate: { value: 80, prev: 90 },
  },
} as const
it('preserves project and window for supported comparisons', () => {
  const html = renderToStaticMarkup(createElement(DeliveryAdvice, baseline))
  expect(html).toContain('gallery')
  expect(html).toContain('24h')
  expect(html).toContain('Check cache reuse')
  expect(html).toContain('Investigate slower responses')
  expect(html).not.toContain('Review response statuses')
})
it('skips comparison advice for tiny samples but still surfaces unsuccessful requests', () => {
  const small = {
    ...baseline,
    kpis: { ...baseline.kpis, requests: { value: 2, prev: 2 } },
    summary: { successfulDeliveries: 2, failedRequests: 0 },
  }
  expect(renderToStaticMarkup(createElement(DeliveryAdvice, small))).toBe('')
  const html = renderToStaticMarkup(
    createElement(DeliveryAdvice, {
      ...small,
      summary: { successfulDeliveries: 1, failedRequests: 1 },
    }),
  )
  expect(html).toContain('Review response statuses')
  expect(html).not.toContain('Check cache reuse')
})
