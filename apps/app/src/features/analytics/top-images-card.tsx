import { useState } from 'react'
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

export function TopImagesCard({
  topImages,
  topImagesByBytes,
  windowDescription,
}: {
  topImages: TopImageRow[]
  topImagesByBytes: TopImageRow[]
  windowDescription: string
}) {
  const [topMetric, setTopMetric] = useState<'requests' | 'bytes'>('requests')
  const images = topMetric === 'bytes' ? topImagesByBytes : topImages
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
              setTopMetric(v[0])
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
            label: image.label,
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
