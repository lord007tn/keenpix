import { type PointerEvent, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/cn/utils'
import {
  encodeCanvas,
  OUTPUT_FORMATS,
  type OutputFormat,
} from './helpers/image-playground/encode-canvas'
import { getInspectorAxis } from './helpers/image-playground/get-inspector-axis'

const ZOOMS = [1, 2, 4, 8]
const OVERVIEW_SIZE = 144

interface Encode {
  bytes: number
  format: OutputFormat
  quality: number
  url: string
}

interface OwnImageInspectorProps {
  encode: Encode | null
  encodePending: boolean
  format: OutputFormat
  quality: number
  source: {
    bytes: number
    canvas: HTMLCanvasElement
    height: number
    url: string
    width: number
  }
  unsupported: OutputFormat[]
  width: number
}

export function OwnImageInspector({
  encode,
  encodePending,
  format,
  quality,
  source,
  unsupported,
  width,
}: OwnImageInspectorProps) {
  const paneRef = useRef<HTMLDivElement>(null)
  const drag = useRef({ clientX: 0, clientY: 0, pointerId: -1, x: 0, y: 0 })
  const [pane, setPane] = useState({ height: 0, width: 0 })
  const [zoom, setZoom] = useState(2)
  const [center, setCenter] = useState({ x: 0.5, y: 0.5 })
  const [second, setSecond] = useState<{
    format: OutputFormat
    quality: number
  } | null>(null)
  const [secondEncode, setSecondEncode] = useState<Encode | null>(null)
  const [secondError, setSecondError] = useState('')
  const { canvas } = source
  const secondFormat = second?.format
  const secondQuality = second?.quality

  useEffect(() => {
    const element = paneRef.current
    if (!element) {
      return
    }
    // All panes are the same size, so measuring the first is enough.
    const observer = new ResizeObserver(([entry]) => {
      if (entry) {
        setPane({
          height: entry.contentRect.height,
          width: entry.contentRect.width,
        })
      }
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (!(secondFormat && secondQuality)) {
      return
    }
    const controller = new AbortController()
    let url = ''
    // Slightly later than the main encode, so that one goes first when a width
    // change restarts both.
    const timer = setTimeout(async () => {
      const result = await encodeCanvas(
        canvas,
        { format: secondFormat, quality: secondQuality, width },
        controller.signal,
      )
      if (!result || controller.signal.aborted) {
        return
      }
      if (result.status !== 'ready') {
        setSecondError(
          result.status === 'unsupported'
            ? `This browser can't encode ${secondFormat.toUpperCase()} locally. Choose another format for encode B.`
            : 'Could not create encode B. Try a smaller width or another format.',
        )
        return
      }
      url = URL.createObjectURL(result.blob)
      setSecondEncode({
        bytes: result.blob.size,
        format: secondFormat,
        quality: secondQuality,
        url,
      })
    }, 200)
    return () => {
      controller.abort()
      clearTimeout(timer)
      // The result belongs to these settings, so it goes when they do.
      setSecondEncode(null)
      setSecondError('')
      if (url) {
        URL.revokeObjectURL(url)
      }
    }
  }, [canvas, secondFormat, secondQuality, width])

  // Every pane draws its image into this same frame, so one position always
  // shows the same part of the picture whatever each file's pixel size is.
  const frameWidth = width * zoom
  const frameHeight =
    Math.max(1, Math.round((source.height * width) / source.width)) * zoom
  const horizontal = getInspectorAxis(pane.width, frameWidth, center.x)
  const vertical = getInspectorAxis(pane.height, frameHeight, center.y)
  const overviewScale = OVERVIEW_SIZE / Math.max(source.width, source.height)

  const panes = [
    {
      name: 'Original',
      alt: 'Magnified detail of your original file',
      image: { bytes: source.bytes, url: source.url },
      detail: `${source.width}×${source.height}`,
      // Smooth only while shrinking; enlarged pixels stay visible as pixels.
      pixelated: frameWidth >= source.width,
      empty: '',
    },
    {
      name: 'Encode A',
      alt: 'The same detail in encode A',
      image: encode,
      detail: encode
        ? `${encode.format.toUpperCase()} q${encode.quality}`
        : `${format.toUpperCase()} q${quality}`,
      pixelated: true,
      empty: encodePending ? 'Encoding…' : 'No encode to inspect',
    },
    ...(second
      ? [
          {
            name: 'Encode B',
            alt: 'The same detail in encode B',
            image: secondEncode,
            detail: secondEncode
              ? `${secondEncode.format.toUpperCase()} q${secondEncode.quality}`
              : `${second.format.toUpperCase()} q${second.quality}`,
            pixelated: true,
            empty: secondError ? 'No encode to inspect' : 'Encoding…',
          },
        ]
      : []),
  ]

  let secondSummary = secondError
  if (second && !secondError) {
    secondSummary = 'Encoding B…'
    if (secondEncode) {
      secondSummary = `Encode B is ${(secondEncode.bytes / 1024).toFixed(1)} KB.`
      if (encode) {
        const difference = secondEncode.bytes - encode.bytes
        const size = `${(Math.abs(difference) / 1024).toFixed(1)} KB (${((Math.abs(difference) / encode.bytes) * 100).toFixed(1)}%)`
        secondSummary =
          difference === 0
            ? `Encodes A and B are both ${secondEncode.bytes.toLocaleString('en-US')} bytes.`
            : `Encode B is ${size} ${difference < 0 ? 'smaller' : 'larger'} than encode A.`
      }
    }
  }

  function moveToOverviewPoint(event: PointerEvent<HTMLDivElement>) {
    const bounds = event.currentTarget.getBoundingClientRect()
    setCenter({
      x: (event.clientX - bounds.left) / bounds.width,
      y: (event.clientY - bounds.top) / bounds.height,
    })
  }

  return (
    <div className="mt-10 flex flex-col gap-5 rounded-xl border p-4 sm:p-6">
      <div>
        <h3 className="font-semibold text-lg">Inspect the fine detail</h3>
        <p className="mt-1 max-w-3xl text-muted-foreground text-sm leading-relaxed">
          Drag any pane or use the sliders to compare the same spot. Encode A
          uses the settings above. At 100%, one encoded pixel fills one CSS
          pixel.
        </p>
      </div>

      <div
        className={cn(
          'grid gap-2 sm:gap-3',
          second ? 'grid-cols-3' : 'grid-cols-2',
        )}
      >
        {panes.map((item, index) => (
          <figure className="min-w-0" key={item.name}>
            <div className="overflow-hidden rounded-lg border bg-muted">
              <div
                className="relative h-56 cursor-grab touch-none select-none overflow-hidden active:cursor-grabbing sm:h-80"
                data-inspector-pane={item.name}
                onPointerCancel={() => {
                  drag.current.pointerId = -1
                }}
                onPointerDown={(event) => {
                  if (event.button !== 0 || !event.isPrimary) {
                    return
                  }
                  event.currentTarget.setPointerCapture(event.pointerId)
                  drag.current = {
                    clientX: event.clientX,
                    clientY: event.clientY,
                    pointerId: event.pointerId,
                    x: horizontal.center,
                    y: vertical.center,
                  }
                }}
                onPointerMove={(event) => {
                  const start = drag.current
                  if (event.pointerId === start.pointerId) {
                    setCenter({
                      x: start.x - (event.clientX - start.clientX) / frameWidth,
                      y:
                        start.y - (event.clientY - start.clientY) / frameHeight,
                    })
                  }
                }}
                onPointerUp={() => {
                  drag.current.pointerId = -1
                }}
                ref={index === 0 ? paneRef : undefined}
              >
                {item.image ? (
                  // Positioned images reuse the browser's decode of each file;
                  // a zoomed canvas would allocate another full-size copy.
                  <img
                    alt={item.alt}
                    className="absolute max-w-none"
                    draggable={false}
                    height={frameHeight}
                    src={item.image.url}
                    style={{
                      height: frameHeight,
                      imageRendering: item.pixelated ? 'pixelated' : 'auto',
                      left: horizontal.offset,
                      top: vertical.offset,
                      width: frameWidth,
                    }}
                    width={frameWidth}
                  />
                ) : (
                  <div className="flex h-full items-center justify-center p-4 text-center text-muted-foreground text-sm">
                    {item.empty}
                  </div>
                )}
              </div>
            </div>
            <figcaption className="mt-2 text-xs">
              <span className="block font-medium">{item.name}</span>
              <span className="block text-muted-foreground tabular-nums">
                <span className="block break-words sm:inline">
                  {item.detail}
                </span>
                <span className="hidden sm:inline"> · </span>
                {item.image
                  ? `${(item.image.bytes / 1024).toFixed(1)} KB`
                  : '—'}
              </span>
            </figcaption>
          </figure>
        ))}
      </div>

      <div className="grid gap-6 md:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-4">
          <fieldset>
            <legend className="mb-1 text-muted-foreground text-xs">Zoom</legend>
            <div className="flex gap-1">
              {ZOOMS.map((value) => (
                <button
                  aria-pressed={zoom === value}
                  className="min-h-11 flex-1 rounded-md border px-2 text-sm tabular-nums hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring aria-pressed:bg-primary aria-pressed:text-primary-foreground"
                  key={value}
                  onClick={() => {
                    // Zoom around what is on screen, not an out-of-range drag.
                    setCenter({ x: horizontal.center, y: vertical.center })
                    setZoom(value)
                  }}
                  type="button"
                >
                  {value * 100}%
                </button>
              ))}
            </div>
          </fieldset>
          <div className="flex items-center gap-4">
            <div
              className="flex shrink-0 items-center justify-center"
              style={{ width: OVERVIEW_SIZE }}
            >
              {/* A pointer shortcut; the sliders are the keyboard path. */}
              <div
                aria-hidden="true"
                className="relative cursor-crosshair touch-none select-none overflow-hidden rounded border bg-muted"
                data-inspector-overview=""
                onPointerDown={(event) => {
                  if (event.button === 0 && event.isPrimary) {
                    event.currentTarget.setPointerCapture(event.pointerId)
                    moveToOverviewPoint(event)
                  }
                }}
                onPointerMove={(event) => {
                  if (event.buttons === 1 && event.isPrimary) {
                    moveToOverviewPoint(event)
                  }
                }}
                style={{
                  height: Math.max(8, source.height * overviewScale),
                  width: Math.max(8, source.width * overviewScale),
                }}
              >
                <img
                  alt=""
                  className="h-full w-full"
                  draggable={false}
                  height={source.height}
                  src={source.url}
                  width={source.width}
                />
                <div
                  className="absolute border-2 border-primary ring-1 ring-background"
                  style={{
                    height: `${vertical.visible * 100}%`,
                    left: `${horizontal.start * 100}%`,
                    top: `${vertical.start * 100}%`,
                    width: `${horizontal.visible * 100}%`,
                  }}
                />
              </div>
            </div>
            <div className="flex min-w-0 flex-1 flex-col">
              {[
                { axis: 'x' as const, label: 'Horizontal', view: horizontal },
                { axis: 'y' as const, label: 'Vertical', view: vertical },
              ].map(({ axis, label, view }) => (
                <label className="flex flex-col" key={axis}>
                  <span className="text-muted-foreground text-xs">
                    {label} position
                  </span>
                  <input
                    aria-valuetext={`${Math.round(view.pan * 100)}%`}
                    className="min-h-11 w-full accent-primary disabled:opacity-50"
                    disabled={view.visible === 1}
                    max={100}
                    min={0}
                    onChange={(event) =>
                      setCenter({
                        x: horizontal.center,
                        y: vertical.center,
                        [axis]:
                          view.visible / 2 +
                          (Number(event.target.value) / 100) *
                            (1 - view.visible),
                      })
                    }
                    // One arrow press moves at most a quarter of the pane, so
                    // the keyboard can reach every pixel at any zoom.
                    step={
                      view.visible > 0 && view.visible < 1
                        ? Math.min(1, (25 * view.visible) / (1 - view.visible))
                        : 1
                    }
                    type="range"
                    value={view.pan * 100}
                  />
                </label>
              ))}
            </div>
          </div>
        </div>

        <div className="flex min-w-0 flex-col gap-4">
          <Button
            aria-expanded={second !== null}
            className="min-h-11 self-start"
            onClick={() =>
              setSecond(
                second
                  ? null
                  : {
                      format,
                      quality: quality >= 50 ? quality - 20 : quality + 20,
                    },
              )
            }
            type="button"
            variant="outline"
          >
            {second ? 'Remove encode B' : 'Compare a second encode'}
          </Button>
          {second ? (
            <>
              <fieldset>
                <legend className="mb-1 text-muted-foreground text-xs">
                  Encode B format
                </legend>
                <div className="flex gap-1">
                  {OUTPUT_FORMATS.map((option) => (
                    <button
                      aria-pressed={second.format === option.value}
                      className="min-h-11 flex-1 rounded-md border px-2 text-sm hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50 aria-pressed:bg-primary aria-pressed:text-primary-foreground"
                      disabled={unsupported.includes(option.value)}
                      key={option.value}
                      onClick={() =>
                        setSecond({ ...second, format: option.value })
                      }
                      type="button"
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </fieldset>
              <label className="flex flex-col gap-1">
                <span className="flex justify-between text-muted-foreground text-xs">
                  Encode B quality{' '}
                  <span className="tabular-nums">{second.quality}</span>
                </span>
                <input
                  className="min-h-11 accent-primary"
                  max={95}
                  min={30}
                  onChange={(event) =>
                    setSecond({
                      ...second,
                      quality: Number(event.target.value),
                    })
                  }
                  step={5}
                  type="range"
                  value={second.quality}
                />
              </label>
            </>
          ) : (
            <p className="text-muted-foreground text-sm leading-relaxed">
              Try another format or quality at the same width and see whether
              the bytes saved are worth the difference.
            </p>
          )}
          <p
            aria-live="polite"
            className={cn(
              'min-h-5 text-sm tabular-nums',
              secondError ? 'text-destructive' : 'text-muted-foreground',
            )}
          >
            {secondSummary}
          </p>
        </div>
      </div>
    </div>
  )
}
