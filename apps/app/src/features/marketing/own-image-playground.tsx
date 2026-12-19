import { DownloadIcon, ImageUpIcon, LockIcon } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { buttonVariants } from '@/components/ui/button'
import { cn } from '@/lib/cn/utils'
import {
  checkPlaygroundImage,
  PLAYGROUND_HEADER_BYTES,
} from './helpers/image-playground/check-playground-image'
import { readImageHeader } from './utils/image-header/read-image-header'

const WIDTH_PRESETS = [320, 640, 960, 1200, 1600]
const MAX_OUTPUT_WIDTH = 1600
const FILE_EXTENSION = /\.[^.]+$/
const FORMATS = [
  { value: 'webp', label: 'WebP' },
  { value: 'jpeg', label: 'JPEG' },
  { value: 'avif', label: 'AVIF' },
] as const

type OutputFormat = (typeof FORMATS)[number]['value']

interface Source {
  bytes: number
  // A copy capped at the largest output width, so re-encodes never hold or
  // redraw the full-resolution decode.
  canvas: HTMLCanvasElement
  format: string
  height: number
  name: string
  url: string
  width: number
}

interface Output {
  bytes: number
  format: OutputFormat
  height: number
  quality: number
  url: string
  width: number
}

export function OwnImagePlayground() {
  const inputId = useId()
  const [source, setSource] = useState<Source | null>(null)
  const [output, setOutput] = useState<Output | null>(null)
  const [format, setFormat] = useState<OutputFormat>('webp')
  const [width, setWidth] = useState(960)
  const [quality, setQuality] = useState(70)
  const [status, setStatus] = useState('idle')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [unsupported, setUnsupported] = useState<OutputFormat[]>([])
  const [divider, setDivider] = useState(50)
  const [dragging, setDragging] = useState(false)
  // Only the newest pick may land: a slow decode of an earlier file must not
  // replace a later one.
  const latestLoad = useRef(0)

  useEffect(() => {
    return () => {
      // A decode can finish after navigation, when no source cleanup can run.
      latestLoad.current += 1
    }
  }, [])

  const maxWidth = source ? Math.min(source.width, MAX_OUTPUT_WIDTH) : 1600
  const widthOptions = [
    ...WIDTH_PRESETS.filter((preset) => preset < maxWidth),
    maxWidth,
  ]
  const outputWidth = Math.min(width, maxWidth)

  async function openFile(file: File | undefined) {
    if (!file) {
      return
    }
    latestLoad.current += 1
    const load = latestLoad.current
    setOutput(null)
    setSource(null)
    setStatus('reading')
    setError('')
    setNotice('')
    const bytes = await file
      .slice(0, PLAYGROUND_HEADER_BYTES)
      .arrayBuffer()
      .catch(() => null)
    if (!bytes) {
      if (load === latestLoad.current) {
        setError(
          'Could not read the file. Select it again or try another image.',
        )
        setStatus('error')
      }
      return
    }
    const header = readImageHeader(new Uint8Array(bytes))
    if (load !== latestLoad.current) {
      return
    }
    const check = checkPlaygroundImage(file.size, header)
    if (!check.ok) {
      setStatus('error')
      setError(check.reason)
      return
    }
    let bitmap: ImageBitmap
    try {
      bitmap = await createImageBitmap(file)
    } catch {
      if (load !== latestLoad.current) {
        return
      }
      setStatus('error')
      setError(
        'This browser could not decode that file. Try exporting it again as JPEG, PNG, or WebP.',
      )
      return
    }
    if (load !== latestLoad.current) {
      bitmap.close()
      return
    }
    const scale = Math.min(1, MAX_OUTPUT_WIDTH / bitmap.width)
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(bitmap.width * scale)
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const context = canvas.getContext('2d')
    if (context) {
      context.imageSmoothingQuality = 'high'
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    }
    const naturalWidth = bitmap.width
    const naturalHeight = bitmap.height
    bitmap.close()
    if (!context) {
      setStatus('error')
      setError('This browser blocked canvas drawing, so nothing was encoded.')
      return
    }
    setSource({
      name: file.name,
      url: URL.createObjectURL(file),
      bytes: file.size,
      format: check.header.format,
      width: naturalWidth,
      height: naturalHeight,
      canvas,
    })
    setWidth(Math.min(960, naturalWidth, MAX_OUTPUT_WIDTH))
    setDivider(50)
  }

  // Canvas encoders vary by browser (Safari has no WebP, most have no AVIF) and
  // silently return PNG instead, so probe each format once with a 1×1 canvas.
  useEffect(() => {
    const probe = document.createElement('canvas')
    probe.width = 1
    probe.height = 1
    for (const option of FORMATS) {
      probe.toBlob((blob) => {
        if (blob?.type !== `image/${option.value}`) {
          setUnsupported((current) => [...new Set([...current, option.value])])
        }
      }, `image/${option.value}`)
    }
  }, [])

  useEffect(() => {
    if (unsupported.includes(format)) {
      setFormat(
        FORMATS.find((option) => !unsupported.includes(option.value))?.value ??
          'jpeg',
      )
    }
  }, [unsupported, format])

  useEffect(() => {
    const url = source?.url
    const canvas = source?.canvas
    return () => {
      if (url) {
        URL.revokeObjectURL(url)
      }
      if (canvas) {
        // Releases the backing store right away instead of waiting for GC.
        canvas.width = 0
        canvas.height = 0
      }
    }
  }, [source])

  useEffect(() => {
    if (!source) {
      return
    }
    let cancelled = false
    setOutput(null)
    setError('')
    setStatus('encoding')
    const timer = setTimeout(async () => {
      const outputHeight = Math.max(
        1,
        Math.round((source.canvas.height * outputWidth) / source.canvas.width),
      )
      const target = document.createElement('canvas')
      target.width = outputWidth
      target.height = outputHeight
      const context = target.getContext('2d')
      if (!context) {
        setStatus('error')
        setError('This browser blocked canvas drawing, so nothing was encoded.')
        return
      }
      if (format === 'jpeg') {
        // JPEG has no alpha; flatten transparency onto white like most encoders.
        context.fillStyle = '#ffffff'
        context.fillRect(0, 0, target.width, target.height)
      }
      context.imageSmoothingQuality = 'high'
      context.drawImage(source.canvas, 0, 0, target.width, target.height)
      const blob = await new Promise<Blob | null>((resolve) =>
        target.toBlob(resolve, `image/${format}`, quality / 100),
      )
      target.width = 0
      target.height = 0
      if (cancelled) {
        return
      }
      // Browsers silently fall back to PNG for formats they cannot encode.
      if (!blob) {
        setError(
          'Could not encode this image. Try a smaller width or another format.',
        )
        setStatus('error')
        return
      }
      if (blob.type !== `image/${format}`) {
        setUnsupported((current) => [...new Set([...current, format])])
        setNotice(
          `This browser can't encode ${format.toUpperCase()} locally. Keenpix encodes it on the server — the live demo above shows a real response.`,
        )
        return
      }
      setOutput({
        url: URL.createObjectURL(blob),
        bytes: blob.size,
        width: outputWidth,
        height: outputHeight,
        format,
        quality,
      })
      setStatus('ready')
    }, 150)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [source, format, outputWidth, quality])

  useEffect(() => {
    const url = output?.url
    return () => {
      if (url) {
        URL.revokeObjectURL(url)
      }
    }
  }, [output?.url])

  let byteChange = ''
  if (source && output) {
    byteChange =
      output.bytes < source.bytes
        ? `${Math.round((1 - output.bytes / source.bytes) * 100)}% fewer bytes than your file`
        : `${Math.round((output.bytes / source.bytes - 1) * 100)}% more bytes than your file — try a lower quality or another format`
  }
  let progress = ''
  if (status === 'reading') {
    progress = 'Reading image…'
  } else if (status === 'encoding') {
    progress = 'Encoding…'
  }
  const baseName = source?.name.replace(FILE_EXTENSION, '') || 'image'
  const extension = output?.format === 'jpeg' ? 'jpg' : output?.format
  const integrationUrl = `https://cdn.keenpix.com/p/<project-id>/img/<url-encoded-source>?fmt=${format}&q=${quality}&w=${outputWidth}`

  return (
    <section className="border-b bg-background" id="try-your-image">
      <div className="mx-auto max-w-6xl px-6 py-20">
        <div className="mb-10 flex flex-col justify-between gap-4 md:flex-row md:items-end">
          <div>
            <span className="font-medium text-muted-foreground text-xs uppercase tracking-wider">
              Your image
            </span>
            <h2 className="mt-2 max-w-2xl font-semibold text-3xl tracking-tight md:text-4xl">
              Try your own image without uploading it.
            </h2>
          </div>
          <p className="max-w-md text-muted-foreground leading-relaxed">
            Resize and re-encode a JPEG, PNG, or WebP with your browser's own
            encoder, then compare how it looks and what it weighs. The file
            never leaves this device. For a real Keenpix response, use the{' '}
            <a className="underline hover:text-foreground" href="#demo">
              live engine demo
            </a>
            .
          </p>
        </div>

        <div className="grid gap-6 lg:grid-cols-[0.9fr_1.1fr]">
          <div className="flex min-w-0 flex-col gap-5">
            {/* biome-ignore lint/a11y/noNoninteractiveElementInteractions: dropping is a pointer shortcut; the wrapped file input stays the keyboard path. */}
            <label
              className={cn(
                'flex min-h-40 cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed p-6 text-center transition-colors focus-within:outline-2 focus-within:outline-ring hover:bg-muted/40',
                dragging && 'border-primary bg-primary/5',
              )}
              htmlFor={inputId}
              onDragLeave={() => setDragging(false)}
              onDragOver={(event) => {
                event.preventDefault()
                setDragging(true)
              }}
              onDrop={(event) => {
                event.preventDefault()
                setDragging(false)
                openFile(event.dataTransfer.files[0])
              }}
            >
              <ImageUpIcon className="size-6 text-muted-foreground" />
              <span className="font-medium text-sm">
                {source ? 'Choose another image' : 'Choose or drop an image'}
              </span>
              <span className="text-muted-foreground text-xs">
                JPEG, PNG, or WebP · up to 15 MB and 24 megapixels
              </span>
              <input
                accept="image/jpeg,image/png,image/webp"
                className="sr-only"
                id={inputId}
                onChange={(event) => {
                  openFile(event.target.files?.[0])
                  event.target.value = ''
                }}
                type="file"
              />
            </label>
            <p className="flex items-center gap-2 text-muted-foreground text-xs">
              <LockIcon className="size-3.5 shrink-0" />
              Decoded and encoded in this tab. No upload, no account, nothing
              stored.
            </p>

            <fieldset disabled={!source}>
              <legend className="mb-1 text-muted-foreground text-xs">
                Format
              </legend>
              <div className="flex gap-1">
                {FORMATS.map((option) => (
                  <button
                    aria-pressed={format === option.value}
                    className="min-h-11 flex-1 rounded-md border px-2 text-sm hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50 aria-pressed:bg-primary aria-pressed:text-primary-foreground"
                    disabled={unsupported.includes(option.value)}
                    key={option.value}
                    onClick={() => {
                      setFormat(option.value)
                      setNotice('')
                    }}
                    type="button"
                  >
                    {option.label}
                  </button>
                ))}
              </div>
              {unsupported.length > 0 ? (
                <p className="mt-1 text-muted-foreground text-xs">
                  This browser can't encode{' '}
                  {unsupported.map((value) => value.toUpperCase()).join(' or ')}{' '}
                  locally. Keenpix still serves it from the server.
                </p>
              ) : null}
            </fieldset>
            <fieldset disabled={!source}>
              <legend className="mb-1 text-muted-foreground text-xs">
                Width (px)
              </legend>
              <div className="flex gap-1">
                {widthOptions.map((value) => (
                  <button
                    aria-pressed={outputWidth === value}
                    className="min-h-11 flex-1 rounded-md border px-2 text-sm tabular-nums hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50 aria-pressed:bg-primary aria-pressed:text-primary-foreground"
                    key={value}
                    onClick={() => setWidth(value)}
                    type="button"
                  >
                    {value}
                  </button>
                ))}
              </div>
            </fieldset>
            <label className="flex flex-col gap-1">
              <span className="flex justify-between text-muted-foreground text-xs">
                Quality <span className="tabular-nums">{quality}</span>
              </span>
              <input
                className="min-h-11 accent-primary disabled:opacity-50"
                disabled={!source}
                max={95}
                min={30}
                onChange={(event) => setQuality(Number(event.target.value))}
                step={5}
                type="range"
                value={quality}
              />
            </label>

            <p
              aria-live="polite"
              className={cn(
                'min-h-5 text-sm',
                error ? 'text-destructive' : 'text-muted-foreground',
              )}
            >
              {error || notice || progress}
            </p>

            <dl
              className={cn(
                'grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 text-sm',
                status === 'encoding' && 'opacity-60',
              )}
            >
              <dt className="text-muted-foreground">Your file</dt>
              <dd className="tabular-nums">
                {source
                  ? `${(source.bytes / 1024).toFixed(1)} KB · ${source.format.toUpperCase()} · ${source.width}×${source.height}`
                  : '—'}
              </dd>
              <dt className="text-muted-foreground">Browser encode</dt>
              <dd className="tabular-nums">
                {output
                  ? `${(output.bytes / 1024).toFixed(1)} KB · ${output.format.toUpperCase()} q${output.quality} · ${output.width}×${output.height}`
                  : '—'}
              </dd>
              <dt className="text-muted-foreground">Bytes</dt>
              <dd>{byteChange || '—'}</dd>
            </dl>
            <p className="text-muted-foreground text-xs leading-relaxed">
              Measured from both files in this tab. Keenpix uses a different
              encoder on the server, so delivery sizes may vary.
            </p>
          </div>

          <div className="flex min-w-0 flex-col gap-4">
            <div
              className="relative overflow-hidden rounded-xl border bg-muted"
              style={{
                aspectRatio: output
                  ? `${output.width} / ${output.height}`
                  : '1200 / 630',
              }}
            >
              {source && output ? (
                <>
                  <img
                    alt="Your original file"
                    className="absolute inset-0 h-full w-full object-contain"
                    height={source.height}
                    src={source.url}
                    width={source.width}
                  />
                  <img
                    alt={`Browser-encoded ${output.format.toUpperCase()} at ${output.width}px, quality ${output.quality}`}
                    className="absolute inset-0 h-full w-full object-contain"
                    height={output.height}
                    src={output.url}
                    style={{ clipPath: `inset(0 0 0 ${divider}%)` }}
                    width={output.width}
                  />
                  <div
                    aria-hidden="true"
                    className="absolute inset-y-0 w-0.5 bg-background shadow"
                    style={{ left: `${divider}%` }}
                  />
                  <span className="absolute top-2 left-2 rounded bg-background/85 px-2 py-1 text-xs">
                    Original
                  </span>
                  <span className="absolute top-2 right-2 rounded bg-background/85 px-2 py-1 text-xs">
                    {output.format.toUpperCase()} · {output.width}px · q
                    {output.quality}
                  </span>
                </>
              ) : (
                <div className="flex h-full items-center justify-center p-6 text-center text-muted-foreground text-sm">
                  Pick an image to compare the original with a resized,
                  re-encoded copy side by side.
                </div>
              )}
            </div>
            <label className="flex flex-col gap-1">
              <span className="text-muted-foreground text-xs">
                Comparison divider — left is your original, right is the browser
                encode
              </span>
              <input
                className="min-h-11 accent-primary disabled:opacity-50"
                disabled={!output}
                max={100}
                min={0}
                onChange={(event) => setDivider(Number(event.target.value))}
                type="range"
                value={divider}
              />
            </label>
            <div className="flex flex-col gap-2 sm:flex-row">
              {output ? (
                <a
                  className={buttonVariants({
                    className: 'min-h-11',
                    variant: 'outline',
                  })}
                  download={`${baseName}-${output.width}w-q${output.quality}.${extension}`}
                  href={output.url}
                >
                  <DownloadIcon data-icon="inline-start" />
                  Download {output.format.toUpperCase()} (
                  {(output.bytes / 1024).toFixed(1)} KB)
                </a>
              ) : null}
            </div>

            <div className="rounded-xl border bg-muted/30 p-5">
              <h3 className="font-semibold">Serve it from your origin</h3>
              <p className="mt-1 text-muted-foreground text-sm leading-relaxed">
                Keenpix fetches the image from the host you already use and
                serves the same settings from one URL — no re-upload. Every
                transform is included; you pay for managed delivery.
              </p>
              <code className="mt-3 block overflow-x-auto whitespace-nowrap rounded bg-muted p-2 font-mono text-xs">
                {integrationUrl}
              </code>
              <div className="mt-4 flex flex-wrap gap-2">
                <a
                  className={buttonVariants({ className: 'min-h-11' })}
                  href="/signup"
                >
                  Start free trial
                </a>
                <a
                  className={buttonVariants({
                    className: 'min-h-11',
                    variant: 'outline',
                  })}
                  href="/docs/getting-started/cloud-quickstart"
                >
                  Cloud quickstart
                </a>
                <a
                  className={buttonVariants({
                    className: 'min-h-11',
                    variant: 'ghost',
                  })}
                  href="/image-audit"
                >
                  Audit a whole page →
                </a>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}
