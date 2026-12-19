import { Link } from '@tanstack/react-router'
import { ArrowRightIcon } from 'lucide-react'
import type { HistorySearch } from '@/helpers/history/window'
import type { AnalyticsSummary, DashboardKpis } from '@/shared/types'

// Causes follow the errors the transform service records. Signature, plan and
// unknown-project rejections happen before a request reaches these analytics.
const STATUS_ADVICE: Record<
  string,
  { title: string; body: string; verify: string } | undefined
> = {
  '400': {
    title: 'Invalid source URLs',
    body: 'The source image URL was malformed or did not use http or https. Check how your site builds and encodes image URLs.',
    verify: 'Load a corrected image URL and confirm it returns 200.',
  },
  '403': {
    title: 'Blocked image sources',
    body: 'The source host may be missing from the project’s allowed origins, or it may resolve to a private address. Add a host only if you recognize and trust it.',
    verify: 'Load an affected image again and confirm it returns 200.',
  },
  '413': {
    title: 'Source images too large',
    body: 'A source or watermark file exceeded the size limit. Replace it with a smaller file.',
    verify: 'Load the replaced image and confirm it returns 200.',
  },
  '500': {
    title: 'Unexpected Keenpix errors',
    body: 'Keenpix failed for a reason it could not classify, so this status does not identify a cause. Retry an affected image. If it keeps failing, check the transform logs if you self-host, or contact support.',
    verify: 'Load an affected image again and confirm it returns 200.',
  },
  '502': {
    title: 'Source images could not be used',
    body: 'Open the original image URL and any watermark URL directly. Check for missing files, access errors, redirect loops or invalid images.',
    verify:
      'Once the original opens as an image, load it through Keenpix and confirm it returns 200.',
  },
  '503': {
    title: 'Image processing was busy',
    body: 'Keenpix ran out of transform capacity. Retry after a few seconds. If this repeats, reduce the number of distinct widths, qualities and formats. Prewarm popular variants outside peak hours.',
    verify:
      'Load an affected image again and confirm it returns 200, then check this status after your next busy period.',
  },
  '504': {
    title: 'Image sources timed out',
    body: 'A source or watermark image took too long to arrive. Check the response time and file size of the original URL.',
    verify:
      'Once the original loads quickly, load it through Keenpix and confirm it returns 200.',
  },
}

export function DeliveryAdvice({
  kpis,
  statusCounts = [],
  summary,
  search,
}: {
  kpis: Pick<DashboardKpis, 'p95' | 'hitRate' | 'requests'>
  statusCounts?: readonly { requests: number; status: number }[]
  summary: Pick<AnalyticsSummary, 'failedRequests' | 'successfulDeliveries'>
  search: HistorySearch & { project?: string }
}) {
  const { p95, hitRate, requests } = kpis
  const findings: { title: string; body: string }[] = []
  const statuses = statusCounts
    .filter(
      ({ requests: count, status }) =>
        count > 0 && (status < 200 || status >= 300),
    )
    .sort((a, b) => b.requests - a.requests || a.status - b.status)
  if (summary.failedRequests > 0 && statuses.length === 0) {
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
  if (!(findings.length || statuses.length)) {
    return null
  }
  return (
    <section className="rounded-xl border bg-card p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">Delivery checks</h2>
        <Link
          className="inline-flex items-center gap-1 font-medium text-foreground text-sm underline underline-offset-4"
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
        {statuses.map(({ requests: count, status }) => {
          const advice = STATUS_ADVICE[status]
          return (
            <li className="py-2 text-sm" key={status}>
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <strong className="font-medium">
                  {status} · {advice?.title ?? 'Unsuccessful responses'} ·{' '}
                  {count.toLocaleString()}{' '}
                  {count === 1 ? 'request' : 'requests'}
                </strong>
                <Link
                  className="font-medium text-foreground underline underline-offset-4"
                  search={{ ...search, status: [String(status)] }}
                  to="/app/analytics"
                >
                  View {status} requests
                </Link>
              </div>
              <p className="text-muted-foreground">
                {advice?.body ??
                  'This status alone does not identify a cause. Review the affected images and when the responses occurred.'}
              </p>
              {advice ? (
                <p className="mt-2 text-muted-foreground">
                  <span className="block font-medium text-foreground">
                    Verify the fix
                  </span>
                  {advice.verify}
                </p>
              ) : null}
            </li>
          )
        })}
        {findings.map((f) => (
          <li className="py-2 text-sm" key={f.title}>
            <strong className="font-medium">{f.title}</strong>
            <p className="text-muted-foreground">{f.body}</p>
          </li>
        ))}
      </ul>
      {statuses.length > 0 ? (
        <p className="mt-2 text-muted-foreground text-xs">
          Earlier responses stay in these counts until they leave the selected
          window, so a fix does not clear them immediately.
        </p>
      ) : null}
    </section>
  )
}
