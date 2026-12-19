import {
  buildImageUrl,
  buildSrcSet,
  createManagedKeenpixConfig,
} from '@keenpix/core'
import { Link, useRouteContext } from '@tanstack/react-router'
import { CheckIcon, CopyIcon, TriangleAlertIcon } from 'lucide-react'
import { useId, useRef, useState } from 'react'
import { CodeBlock } from '@/components/app/code-block'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import type { Project } from '@/shared/types'

const EMBED_WIDTHS = [400, 800, 1200, 1600]
const DISPLAY_WIDTH = 800
const LOCAL_HOSTNAMES = ['localhost', '127.0.0.1', '[::1]']
const TRAILING_SLASHES_RE = /\/+$/

interface GuideProps {
  initiallyOpen?: boolean
  project: Project
}

// A preview can add traffic on refetch. Keep the guide open until the user closes it.
export function QuickStart(props: GuideProps) {
  return <FirstImageGuide key={props.project.id} {...props} />
}

function CopyableCode({ code, label }: { code: string; label: string }) {
  const [result, setResult] = useState<{ code: string; ok: boolean }>()
  // Editing the image or alt text changes the code, which makes a copy stale.
  const current = result?.code === code ? result : undefined
  let message = ''
  if (current) {
    message = current.ok
      ? `${label} copied.`
      : 'Copying is blocked. Select the text to copy it.'
  }
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium">{label}</span>
        <Button
          aria-label={`Copy ${label}`}
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(code)
              setResult({ code, ok: true })
            } catch {
              setResult({ code, ok: false })
            }
          }}
          size="sm"
          type="button"
          variant="outline"
        >
          {current?.ok ? (
            <CheckIcon data-icon="inline-start" />
          ) : (
            <CopyIcon data-icon="inline-start" />
          )}
          {current?.ok ? 'Copied' : 'Copy'}
        </Button>
      </div>
      <CodeBlock>{code}</CodeBlock>
      <p className="text-muted-foreground text-xs" role="status">
        {message}
      </p>
    </div>
  )
}

function FirstImageGuide({ project, initiallyOpen = true }: GuideProps) {
  const [open, setOpen] = useState(initiallyOpen)
  const { cloud, orgRole } = useRouteContext({ from: '/app' })
  const canManage = !cloud || orgRole === 'owner' || orgRole === 'admin'
  const id = useId()
  const sourceRef = useRef<HTMLInputElement>(null)
  const resultRef = useRef<HTMLHeadingElement>(null)
  const [source, setSource] = useState('')
  const [alt, setAlt] = useState('')
  const [error, setError] = useState<{ blocked?: boolean; message: string }>()
  const [image, setImage] = useState<{
    attempt: number
    height?: number
    src: string
    status: 'failed' | 'loading' | 'ready'
    width?: number
  }>()

  function submitSource() {
    const value = source.trim()
    const url = URL.canParse(value) ? new URL(value) : undefined
    let problem: typeof error
    if (!(url && ['http:', 'https:'].includes(url.protocol))) {
      problem = { message: 'Enter a full image URL, starting with https://.' }
    } else if (url.username || url.password) {
      problem = {
        message:
          'Remove the username and password. Image URLs are public in your page.',
      }
    } else if (
      !project.allowedOrigins.some(
        (host) => url.hostname === host || url.hostname.endsWith(`.${host}`),
      )
    ) {
      problem = {
        blocked: true,
        message: `${url.hostname} is not an allowed host for this project.`,
      }
    }
    setError(problem)
    if (problem || !url) {
      setImage(undefined)
      sourceRef.current?.focus()
      return
    }
    url.hash = ''
    setImage((previous) => ({
      attempt: (previous?.attempt ?? 0) + 1,
      src: url.href,
      status: 'loading',
    }))
  }

  const maxWidth = Math.min(project.maxWidth || 1600, 1600)
  // Probe the largest candidate once. Smaller originals must never advertise a larger width.
  const widthLimit = Math.min(image?.width ?? maxWidth, maxWidth)
  const displayWidth = Math.min(DISPLAY_WIDTH, widthLimit)
  const widths = [
    ...EMBED_WIDTHS.filter((width) => width < widthLimit),
    widthLimit,
  ]
  // Pin the options that would make srcset widths wrong if the project defaults
  // say otherwise: a default DPR multiplies width, and `fill` distorts height.
  const transform = {
    dpr: 1,
    fit: 'inside' as const,
    format: project.autoFormat ? ('auto' as const) : ('webp' as const),
  }

  let previewUrl = ''
  let imageUrl = ''
  let code = ''
  let deliveryHost = 'cdn.keenpix.com'
  let localOnly = false
  // `image` is only set by a submit in the browser, so `window` is available.
  if (image) {
    const config = cloud
      ? createManagedKeenpixConfig(project.id)
      : { baseUrl: window.location.origin, projectId: project.id }
    if (!cloud) {
      deliveryHost = window.location.host
      localOnly = LOCAL_HOSTNAMES.includes(window.location.hostname)
    }
    imageUrl = buildImageUrl(config, image.src, {
      ...transform,
      width: displayWidth,
    })
    if (project.requireSignedUrls) {
      const options = [
        project.signedUrlTtlSeconds
          ? `      expiresAt: Date.now() + ${project.signedUrlTtlSeconds} * 1000,\n`
          : '',
        '      keyVersion: Number(process.env.KEENPIX_SIGNING_KEY_VERSION),\n',
        cloud
          ? `      signatureParams: { project: ${JSON.stringify(project.id)} },\n`
          : '',
        '      src: source,\n',
      ].join('')
      code = `// Run on your server${project.signedUrlTtlSeconds ? '' : ' or at build time'}. Never send the secret to the browser.
import { signTransformUrl } from '@keenpix/sdk/signing'

const source = ${JSON.stringify(image.src)}
const widths = [${widths.join(', ')}]

// Call getImage() on each server render and pass its attributes to <img>.
export function getImage() {
  const urls = widths.map((width) => {
    const url = new URL(${JSON.stringify(imageUrl)})
    url.searchParams.set('w', String(width))
    return signTransformUrl(url, process.env.KEENPIX_SIGNING_SECRET, {
${options}    })
  })

  return {
    src: urls[${widths.indexOf(displayWidth)}],
    srcset: urls.map((url, index) => \`\${url} \${widths[index]}w\`).join(', '),
    sizes: '(max-width: ${displayWidth}px) 100vw, ${displayWidth}px',
    alt: ${JSON.stringify(alt)},
  }
}`
    } else {
      const preview = new URL(imageUrl)
      preview.searchParams.set('w', String(maxWidth))
      // Delivery excludes this marker from first-image measurement. It must
      // never reach the code a customer copies.
      preview.searchParams.set('__keenpix_preview', '1')
      previewUrl = preview.toString()
      const srcset = buildSrcSet(config, image.src, widths, transform)
      const attributes = [
        ['src', imageUrl],
        ['srcset', srcset.replaceAll(', ', ',\n    ')],
        ['sizes', `(max-width: ${displayWidth}px) 100vw, ${displayWidth}px`],
        ['width', String(displayWidth)],
        [
          'height',
          image.width && image.height
            ? String(
                Math.max(
                  1,
                  Math.round((image.height * displayWidth) / image.width),
                ),
              )
            : '',
        ],
        ['alt', alt],
        ['decoding', 'async'],
        ['style', 'max-width: 100%; height: auto'],
      ]
      code = `<img\n${attributes
        .map(
          ([name, value]) =>
            `  ${name}="${value.replaceAll('&', '&amp;').replaceAll('"', '&quot;')}"`,
        )
        .join('\n')}\n/>`
    }
  }

  let status = ''
  if (image && !project.requireSignedUrls) {
    status = {
      failed: '',
      loading: 'Fetching and optimizing your image…',
      ready: `Preview delivered at ${image.width} × ${image.height} pixels.`,
    }[image.status]
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <button
            aria-expanded={open}
            className="flex w-full items-center justify-between gap-3 text-left"
            onClick={() => setOpen(!open)}
            type="button"
          >
            Build an image embed
            <span className="text-primary text-sm">
              {open ? 'Hide' : 'Open'}
            </span>
          </button>
        </CardTitle>
        <CardDescription>
          Use a real image to get code for {project.name}. No image is fetched
          until you ask for it.
        </CardDescription>
      </CardHeader>
      <CardContent hidden={!open}>
        <ol className="flex min-w-0 flex-col gap-8">
          <li className="flex min-w-0 flex-col gap-3">
            <h3 className="font-medium">1. Choose an image</h3>
            <form
              className="flex max-w-2xl flex-col gap-4"
              noValidate
              onSubmit={(event) => {
                event.preventDefault()
                submitSource()
              }}
            >
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${id}-source`}>Image URL</Label>
                <Input
                  aria-describedby={
                    error ? `${id}-error ${id}-help` : `${id}-help`
                  }
                  aria-invalid={Boolean(error)}
                  autoCapitalize="none"
                  autoComplete="off"
                  className="font-mono"
                  id={`${id}-source`}
                  onChange={(event) => {
                    setSource(event.target.value)
                    setError(undefined)
                    setImage(undefined)
                  }}
                  placeholder={`${project.origin.replace(TRAILING_SLASHES_RE, '')}/photo.jpg`}
                  ref={sourceRef}
                  spellCheck={false}
                  type="url"
                  value={source}
                />
                {error ? (
                  <p
                    className="text-destructive text-xs"
                    id={`${id}-error`}
                    role="alert"
                  >
                    {error.message}{' '}
                    {error.blocked && canManage ? (
                      <Link
                        className="underline underline-offset-2"
                        search={{ project: project.id, section: 'security' }}
                        to="/app/settings"
                      >
                        Edit allowed hosts
                      </Link>
                    ) : null}
                    {error.blocked && !canManage
                      ? 'Ask an organization owner or admin to add it.'
                      : null}
                  </p>
                ) : null}
                <p
                  className="break-words text-muted-foreground text-xs"
                  id={`${id}-help`}
                >
                  {project.allowedOrigins.length > 0
                    ? `Allowed hosts: ${project.allowedOrigins.join(', ')}.`
                    : 'This project has no allowed hosts yet.'}{' '}
                  Use an image anyone can open. Its full URL, including any
                  query string, will be visible in your page.
                </p>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${id}-alt`}>Alt text (optional)</Label>
                <Input
                  aria-describedby={`${id}-alt-help`}
                  id={`${id}-alt`}
                  onChange={(event) => setAlt(event.target.value)}
                  value={alt}
                />
                <p
                  className="text-muted-foreground text-xs"
                  id={`${id}-alt-help`}
                >
                  Describe the image for screen readers. Leave this empty if it
                  is decorative.
                </p>
              </div>
              {project.requireSignedUrls ? (
                <p className="text-muted-foreground text-xs">
                  This project requires signed URLs, so there is no preview
                  here. Your signing secret must stay on your server.
                </p>
              ) : (
                <p className="text-muted-foreground text-xs">
                  The preview requests up to {maxWidth}px. It appears in your
                  logs
                  {cloud ? ' and counts toward your delivery usage' : ''}.
                </p>
              )}
              <Button className="self-start" type="submit">
                {project.requireSignedUrls ? 'Get signing code' : 'Preview'}
              </Button>
            </form>
          </li>

          {project.requireSignedUrls ? null : (
            <li className="flex min-w-0 flex-col gap-3">
              <h3 className="font-medium" ref={resultRef} tabIndex={-1}>
                2. Check the result
              </h3>
              {image ? null : (
                <p className="text-muted-foreground">
                  Your optimized image will appear here.
                </p>
              )}
              {image && image.status !== 'failed' ? (
                // biome-ignore lint/a11y/noNoninteractiveElementInteractions: load and error events report delivery, not user interaction.
                // biome-ignore lint/correctness/useImageSize: the customer's image size is unknown until it loads.
                <img
                  alt={alt || 'Optimized preview'}
                  className="max-h-96 min-h-24 max-w-full self-start rounded-lg border bg-muted object-contain"
                  key={image.attempt}
                  onError={() => setImage({ ...image, status: 'failed' })}
                  onLoad={(event) =>
                    setImage({
                      ...image,
                      height: event.currentTarget.naturalHeight,
                      status: 'ready',
                      width: event.currentTarget.naturalWidth,
                    })
                  }
                  referrerPolicy="no-referrer"
                  src={previewUrl}
                />
              ) : null}
              <p className="text-muted-foreground" role="status">
                {status}
              </p>
              {image?.status === 'failed' ? (
                <Alert variant="destructive">
                  <TriangleAlertIcon />
                  <AlertTitle>The preview didn’t load</AlertTitle>
                  <AlertDescription className="flex flex-col items-start gap-3">
                    <ul className="list-disc pl-4">
                      <li>
                        Open the original in a private window. It must load
                        without signing in.
                      </li>
                      <li>
                        Check that the URL returns an image, not a web page, and
                        only redirects to allowed hosts.
                      </li>
                      <li>
                        {cloud
                          ? 'Check that your workspace has an active plan.'
                          : 'Check that this server can reach the image host. Private network addresses are blocked.'}
                      </li>
                    </ul>
                    <div className="flex flex-wrap items-center gap-3">
                      <Button
                        onClick={() => {
                          submitSource()
                          // This button unmounts, so keep the reader here.
                          resultRef.current?.focus()
                        }}
                        size="sm"
                        type="button"
                        variant="outline"
                      >
                        Try again
                      </Button>
                      <a href={previewUrl} rel="noreferrer" target="_blank">
                        See the exact error (opens a new tab)
                      </a>
                    </div>
                  </AlertDescription>
                </Alert>
              ) : null}
            </li>
          )}

          <li className="flex min-w-0 flex-col gap-3">
            <h3 className="font-medium">
              {project.requireSignedUrls ? '2' : '3'}. Add it to your site
            </h3>
            {image &&
            (project.requireSignedUrls || image.status === 'ready') ? (
              <>
                {localOnly ? (
                  <Alert>
                    <TriangleAlertIcon />
                    <AlertTitle>
                      This code only works on this computer
                    </AlertTitle>
                    <AlertDescription>
                      It points to {deliveryHost}. Before you publish, open
                      Keenpix at its public HTTPS address and copy the code
                      again.
                    </AlertDescription>
                  </Alert>
                ) : null}
                {project.requireSignedUrls ? (
                  <>
                    <p className="text-muted-foreground">
                      Install <code>@keenpix/sdk</code> on your server. Set{' '}
                      <code>KEENPIX_SIGNING_SECRET</code> and{' '}
                      <code>KEENPIX_SIGNING_KEY_VERSION</code> to the values in{' '}
                      {canManage ? (
                        <Link
                          className="underline underline-offset-2"
                          search={{ project: project.id, section: 'security' }}
                          to="/app/settings"
                        >
                          Security settings
                        </Link>
                      ) : (
                        'Security settings, which an organization owner or admin can open'
                      )}
                      .
                    </p>
                    <CopyableCode code={code} label="Server code" />
                    {project.signedUrlTtlSeconds ? (
                      <p className="text-muted-foreground">
                        These URLs expire after {project.signedUrlTtlSeconds}{' '}
                        seconds. Call <code>getImage()</code> on each server
                        render and expire cached HTML before the URLs expire.
                      </p>
                    ) : null}
                  </>
                ) : (
                  <>
                    <CopyableCode code={code} label="Responsive HTML" />
                    <CopyableCode code={imageUrl} label="Image URL" />
                  </>
                )}
                <p className="text-muted-foreground">
                  If the image displays at a different width, change{' '}
                  <code>sizes</code> to match. Using a framework? See the{' '}
                  <a
                    className="underline underline-offset-2"
                    href="/docs/frameworks"
                  >
                    framework guides
                  </a>
                  {project.requireSignedUrls ? (
                    <>
                      {' '}
                      and{' '}
                      <a
                        className="underline underline-offset-2"
                        href="/docs/concepts/signed-urls"
                      >
                        signed URLs guide
                      </a>
                    </>
                  ) : null}
                  .
                </p>
                <div className="flex flex-col gap-2">
                  <h4 className="font-medium">Verify it’s live</h4>
                  <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-muted-foreground">
                    <li>
                      Publish the change, then open the page on your site.
                    </li>
                    <li>
                      In your browser’s developer tools, open Network and filter
                      by Img. Find the request to{' '}
                      <code className="break-all">{deliveryHost}</code>. It
                      should return status 200 and an image content type.
                    </li>
                    <li>
                      Load the page again with the browser cache disabled.{' '}
                      {cloud ? (
                        <>
                          <code>cf-cache-status</code> or{' '}
                        </>
                      ) : null}
                      <code>x-keenpix-cache</code> should show HIT.
                    </li>
                    <li>
                      Find the request in{' '}
                      <Link
                        className="underline underline-offset-2"
                        search={{ project: project.id, range: '24h' }}
                        to="/app/logs"
                      >
                        Logs
                      </Link>
                      . Images served from{' '}
                      {cloud ? 'the edge cache' : 'a CDN in front of Keenpix'}{' '}
                      may not appear there.
                    </li>
                  </ol>
                </div>
              </>
            ) : (
              <p className="text-muted-foreground">
                {project.requireSignedUrls
                  ? 'Your server code will appear here.'
                  : 'Responsive HTML will appear here after the preview loads.'}
              </p>
            )}
          </li>
        </ol>
      </CardContent>
    </Card>
  )
}
