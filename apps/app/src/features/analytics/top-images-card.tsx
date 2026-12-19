import { BarList } from '@/components/app/bar-list'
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

export type TopImageMetric = 'requests' | 'bytes'

export function TopImagesCard({
  images,
  topMetric,
  onMetricChange,
  windowDescription,
}: {
  images: TopImageRow[]
  topMetric: TopImageMetric
  onMetricChange: (metric: TopImageMetric) => void
  windowDescription: string
}) {
  return (
    <Card>
      <CardHeader className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex flex-col gap-1">
          <CardTitle>Top images</CardTitle>
          <CardDescription>
            {topMetric === 'bytes' ? 'By delivered bytes' : 'By request count'}{' '}
            · {windowDescription}
          </CardDescription>
        </div>
        <ToggleGroup
          aria-label="Rank images by"
          onValueChange={(v: string[]) => {
            if (v[0] === 'requests' || v[0] === 'bytes') {
              onMetricChange(v[0])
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
      <CardContent>
        <BarList
          data={images.map((image) => ({
            id: JSON.stringify([image.sourceHost, image.label]),
            label: image.sourceHost
              ? image.sourceHost + image.label
              : `Unknown host · ${image.label}`,
            value: image[topMetric],
          }))}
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
            topMetric === 'bytes' ? humanBytes(v, 1) : `${compactNumber(v)} req`
          }
        />
      </CardContent>
    </Card>
  )
}
