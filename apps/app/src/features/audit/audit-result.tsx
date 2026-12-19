import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import type { ImageAuditResult } from '@/helpers/audit/read-image-audit'
import { humanBytes } from '@/shared/format'

export function AuditResult({
  audit,
  label,
}: {
  audit: ImageAuditResult
  label: string
}) {
  const [limit, setLimit] = useState(10)
  const headingId = useId()
  return (
    <section aria-labelledby={headingId} className="@container min-w-0">
      <h2 className="font-semibold text-xl" id={headingId}>
        {label}
      </h2>
      <dl className="mt-3 grid @md:grid-cols-3 gap-3 rounded-xl border bg-muted/30 @md:p-5 p-4">
        {[
          ['Estimated image savings', humanBytes(audit.savings)],
          [
            'Measured page LCP (lab)',
            audit.lcp === undefined
              ? 'Unavailable'
              : `${(audit.lcp / 1000).toFixed(2)} s`,
          ],
          ['Flagged images', audit.images.length],
        ].map(([term, value]) => (
          <div
            className="flex @md:flex-col items-baseline justify-between gap-x-3"
            key={term}
          >
            <dt className="text-muted-foreground text-sm">{term}</dt>
            <dd className="text-right font-semibold @md:text-xl text-lg tabular-nums tracking-tight">
              {value}
            </dd>
          </div>
        ))}
      </dl>
      {audit.images.length === 0 ? (
        <p className="mt-4 text-sm">
          Lighthouse flagged no image delivery opportunities in this run. Check
          both device sizes and pages with galleries.
        </p>
      ) : (
        <>
          <h3 className="mt-5 font-semibold text-lg">Where to start</h3>
          <ol className="list-decimal divide-y pl-6 marker:text-muted-foreground marker:text-sm">
            {audit.images.slice(0, limit).map((item) => (
              <li className="py-4 pl-1" key={item.index}>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="min-w-0 font-mono text-sm [overflow-wrap:anywhere]">
                    {item.name}
                  </span>
                  <strong className="text-foreground text-sm">
                    Estimated savings of {humanBytes(item.savings)} from{' '}
                    {humanBytes(item.bytes)}
                  </strong>
                </div>
                {item.reasons.map((reason) => (
                  <p
                    className="mt-2 text-muted-foreground text-sm [overflow-wrap:anywhere]"
                    key={reason}
                  >
                    {reason}
                  </p>
                ))}
              </li>
            ))}
          </ol>
          {limit < audit.images.length ? (
            <Button onClick={() => setLimit(limit + 10)} variant="outline">
              Show more images
            </Button>
          ) : null}
        </>
      )}
    </section>
  )
}
