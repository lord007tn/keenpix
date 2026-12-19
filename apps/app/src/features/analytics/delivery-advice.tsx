import { Link } from '@tanstack/react-router'
import { ArrowRightIcon } from 'lucide-react'
import type { HistorySearch } from '@/helpers/history/window'
import type { AnalyticsSummary, DashboardKpis } from '@/shared/types'

export function DeliveryAdvice({
  kpis,
  summary,
  search,
}: {
  kpis: Pick<DashboardKpis, 'p95' | 'hitRate' | 'requests'>
  summary: Pick<AnalyticsSummary, 'failedRequests' | 'successfulDeliveries'>
  search: HistorySearch & { project?: string }
}) {
  const { p95, hitRate, requests } = kpis
  const findings: { title: string; body: string }[] = []
  if (summary.failedRequests > 0) {
    findings.push({
      title: 'Review response statuses',
      body:
        summary.failedRequests.toLocaleString() +
        ' of ' +
        requests.value.toLocaleString() +
        ' requests fell outside successful deliveries. Check status codes for redirects, blocked hosts and origin errors before changing settings.',
    })
  }
  if (requests.prev >= 100 && requests.value >= 100) {
    if (
      p95.prev > 0 &&
      p95.value >= p95.prev * 1.25 &&
      p95.value - p95.prev >= 100
    ) {
      findings.push({
        title: 'Investigate slower responses',
        body:
          'Estimated p95 latency rose from ' +
          p95.prev +
          ' ms to ' +
          p95.value +
          ' ms. Compare the slowest time windows with your cache misses and source domains.',
      })
    }
    if (
      summary.successfulDeliveries >= 100 &&
      hitRate.prev - hitRate.value >= 10
    ) {
      findings.push({
        title: 'Check cache reuse',
        body:
          'The origin cache hit rate fell from ' +
          hitRate.prev.toFixed(1) +
          '% to ' +
          hitRate.value.toFixed(1) +
          '%. Compare the widths, quality and format of common requests with your prewarm settings.',
      })
    }
  }
  if (!findings.length) {
    return null
  }
  return (
    <section className="rounded-xl border bg-card p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">Delivery checks</h2>
        <Link
          className="inline-flex items-center gap-1 font-medium text-primary text-sm"
          search={search}
          to="/app/analytics"
        >
          Review analytics <ArrowRightIcon className="size-4" />
        </Link>
      </div>
      <p className="mt-1 text-muted-foreground text-xs">
        Origin requests in the selected window. Changes compare with the
        previous window of equal length.
      </p>
      <ul className="mt-3 divide-y">
        {findings.map((f) => (
          <li className="py-2 text-sm" key={f.title}>
            <strong className="font-medium">{f.title}</strong>
            <p className="text-muted-foreground">{f.body}</p>
          </li>
        ))}
      </ul>
    </section>
  )
}
