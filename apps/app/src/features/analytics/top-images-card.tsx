import { CopyIcon } from 'lucide-react'
import { useState } from 'react'
import { BarList } from '@/components/app/bar-list'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { compactNumber, humanBytes } from '@/shared/format'
import type { TopImageRow } from '@/shared/types'
import { STATUS_ADVICE } from './status-advice'

export type TopImageMetric = 'requests' | 'bytes'

const HOST = /^[a-zA-Z0-9._-]+$|^\[[a-fA-F0-9:]+\]$/
const PATH = /^\/[^\s?#\\]*$/

function CopyPaths({ clipboard, count }: { clipboard: string; count: number }) {
  const [result, setResult] = useState<'copied' | 'blocked'>()
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(clipboard)
            setResult('copied')
          } catch {
            setResult('blocked')
          }
        }}
        size="sm"
        type="button"
        variant="outline"
      >
        <CopyIcon aria-hidden="true" />
        Copy {count} {count === 1 ? 'path' : 'paths'}
      </Button>
      <span className="text-muted-foreground text-xs" role="status">
        {result &&
          (result === 'copied'
            ? 'Copied.'
            : 'Copy blocked. Select the paths above to copy them.')}
      </span>
    </div>
  )
}

export function TopImagesCard({
  failureStatus,
  images,
  imagesByBytes,
  topMetric: preferredMetric,
  totalRequests,
  onMetricChange,
  windowDescription,
}: {
  failureStatus?: string
  images: readonly TopImageRow[]
  imagesByBytes: readonly TopImageRow[]
  topMetric: TopImageMetric
  totalRequests: number
  onMetricChange: (metric: TopImageMetric) => void
  windowDescription: string
}) {
  // Each investigation starts with the most frequent failures. Keep the
  // ordinary ranking preference intact when returning to the overview.
  const [failureMetric, setFailureMetric] = useState<TopImageMetric>('requests')
  const topMetric = failureStatus ? failureMetric : preferredMetric
  const setMetric = failureStatus ? setFailureMetric : onMetricChange
  const ranking = topMetric === 'bytes' ? imagesByBytes : images
  const advice = failureStatus ? STATUS_ADVICE[failureStatus] : undefined
  const covered = ranking.reduce((sum, image) => sum + image.requests, 0)
  const rows = ranking.map((image) => {
    // Invalid URLs can leave raw input in the path field. Never offer that
    // input as a source URL or include it in a clipboard export.
    const { sourceHost, label } = image
    const host = HOST.test(sourceHost) ? sourceHost : ''
    const path =
      PATH.test(label) && (host || !label.startsWith('//')) ? label : ''
    return {
      id: JSON.stringify([sourceHost, label]),
      label:
        !path && host
          ? `${host} (path unavailable)`
          : `${host || 'Unknown host · '}${path || 'Path unavailable'}`,
      path: host && path ? host + path : '',
      value: image[topMetric],
    }
  })
  const paths = failureStatus
    ? rows.flatMap((row) => (row.path ? [row.path] : []))
    : []
  const clipboard = paths.join('\n')
  return (
    <Card>
      <CardHeader className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex flex-col gap-1">
          <CardTitle>
            {failureStatus
              ? `Affected images · HTTP ${failureStatus}`
              : 'Top images'}
          </CardTitle>
          <CardDescription>
            {topMetric === 'bytes' ? 'By delivered bytes' : 'By request count'}{' '}
            · {windowDescription}
          </CardDescription>
        </div>
        <ToggleGroup
          aria-label="Rank images by"
          onValueChange={(v: string[]) => {
            if (v[0] === 'requests' || v[0] === 'bytes') {
              setMetric(v[0])
            }
          }}
          size="sm"
          value={[topMetric]}
          variant="outline"
        >
          <ToggleGroupItem value="requests">Requests</ToggleGroupItem>
          <ToggleGroupItem value="bytes">Bytes</ToggleGroupItem>
        </ToggleGroup>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {failureStatus && totalRequests > 0 && covered <= totalRequests ? (
          <p className="text-muted-foreground text-sm">
            {covered.toLocaleString()} of {totalRequests.toLocaleString()}{' '}
            matching {totalRequests === 1 ? 'request' : 'requests'} shown
          </p>
        ) : null}
        {rows.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            {totalRequests > 0
              ? 'Image paths unavailable.'
              : 'No matching requests in this window.'}
          </p>
        ) : null}
        <BarList
          data={rows}
          renderLabel={(label) => {
            const filename = label.lastIndexOf('/') + 1
            return (
              <>
                {label.slice(0, filename)}
                <wbr />
                {label.slice(filename)}
              </>
            )
          }}
          valueFormat={(v) =>
            topMetric === 'bytes'
              ? humanBytes(v, 1)
              : `${failureStatus ? v.toLocaleString() : compactNumber(v)} req`
          }
        />
        {clipboard ? (
          <CopyPaths
            clipboard={clipboard}
            count={paths.length}
            key={clipboard}
          />
        ) : null}
        {advice && totalRequests > 0 ? (
          <div className="flex flex-col gap-2 border-t pt-3 text-muted-foreground text-sm">
            <p className="font-medium text-foreground">{advice.title}</p>
            <p>{advice.body}</p>
            <p>
              <span className="font-medium text-foreground">
                Verify the fix.{' '}
              </span>
              {advice.verify}
            </p>
          </div>
        ) : null}
      </CardContent>
    </Card>
  )
}
