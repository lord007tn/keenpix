import { Link } from '@tanstack/react-router'
import { ArrowRightIcon, FileJsonIcon, ScanSearchIcon } from 'lucide-react'
import { useRef, useState } from 'react'
import { Button, buttonVariants } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { SiteFooter, SiteHeader } from '@/features/blog/blog-chrome'
import { readImageAudit } from '@/helpers/audit/read-image-audit'
import { humanBytes } from '@/shared/format'

export function ImageAudit() {
  const [result, setResult] = useState<ReturnType<typeof readImageAudit>>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [limit, setLimit] = useState(10)
  const file = useRef<HTMLInputElement>(null)
  async function inspect(input: File | FormData) {
    setError('')
    setResult(undefined)
    setLimit(10)
    setBusy(true)
    try {
      if (input instanceof File) {
        if (input.size > 20 * 1024 * 1024) {
          throw new Error('Choose a JSON report smaller than 20 MB.')
        }
        setResult(readImageAudit(JSON.parse(await input.text())))
        return
      }
      const value = String(input.get('page')).trim()
      if (!URL.canParse(value)) {
        throw new Error('Enter the full public URL including https://.')
      }
      const page = new URL(value)
      if (
        !['https:', 'http:'].includes(page.protocol) ||
        page.username ||
        page.password ||
        page.search ||
        page.hash ||
        !page.hostname.includes('.')
      ) {
        throw new Error(
          'Enter a public HTTP or HTTPS address without credentials, query parameters or fragments. For other pages, use a local report.',
        )
      }
      const endpoint = new URL(
        'https://www.googleapis.com/pagespeedonline/v5/runPagespeed',
      )
      endpoint.searchParams.set('url', page.href)
      endpoint.searchParams.set('strategy', String(input.get('device')))
      endpoint.searchParams.set('locale', 'en')
      const response = await fetch(endpoint, {
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        signal: AbortSignal.timeout(90_000),
      })
      if (!response.ok) {
        throw new Error(
          response.status === 429
            ? 'Google’s public audit quota is full. Try later or open a local Lighthouse report.'
            : 'PageSpeed could not analyze this address. Verify the public page or use a local report.',
        )
      }
      setResult(readImageAudit(await response.json()))
    } catch (e) {
      if (e instanceof SyntaxError) {
        setError(
          'This file is not valid JSON. Save the Lighthouse report as JSON instead of HTML.',
        )
      } else if (e instanceof Error && e.name === 'Error') {
        setError(e.message)
      } else {
        setError(
          'Could not complete the audit. Try again or open a local Lighthouse report.',
        )
      }
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="min-h-svh bg-background">
      <SiteHeader />
      <main
        className="mx-auto max-w-5xl px-4 py-10 sm:px-8 sm:py-16"
        id="main-content"
      >
        <p className="flex items-center gap-2 font-medium text-foreground text-sm">
          <ScanSearchIcon className="size-5" />
          Free image audit
        </p>
        <h1 className="mt-4 max-w-3xl text-balance font-semibold text-4xl tracking-tight sm:text-5xl">
          Which images are slowing your page down?
        </h1>
        <p className="mt-4 max-w-2xl text-muted-foreground">
          Find the images with the most room to shrink. Check a public page or
          open a Lighthouse report on this device.
        </p>
        <div className="mt-8 overflow-hidden rounded-xl border bg-card shadow-sm">
          <form
            className="space-y-3 p-5 sm:p-6"
            onSubmit={(event) => {
              event.preventDefault()
              inspect(new FormData(event.currentTarget))
            }}
          >
            <Label htmlFor="page">Public page URL</Label>
            <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto_auto]">
              <Input
                aria-describedby="notice"
                autoComplete="off"
                disabled={busy}
                id="page"
                name="page"
                placeholder="https://example.com"
                required
                type="url"
              />
              <select
                aria-label="Device"
                className="h-9 rounded-md border bg-background px-3 text-sm"
                disabled={busy}
                name="device"
              >
                <option value="mobile">Mobile</option>
                <option value="desktop">Desktop</option>
              </select>
              <Button disabled={busy} type="submit">
                Analyze page <ArrowRightIcon />
              </Button>
            </div>
            <p
              className="text-muted-foreground text-xs leading-relaxed"
              id="notice"
            >
              Analyze page sends this URL to Google PageSpeed Insights. Use
              public pages only. A run can take up to 90 seconds and depends on
              the shared Google quota.
            </p>
          </form>
          <div className="flex flex-wrap items-center justify-between gap-4 border-t bg-muted/30 p-5 sm:p-6">
            <div className="max-w-lg text-sm">
              <strong>Keep the audit local</strong>
              <p className="mt-1 text-muted-foreground">
                In Chrome DevTools, run Lighthouse with Performance selected.
                Save the report as JSON and open it here. The file stays in your
                browser.
              </p>
              <details className="mt-2">
                <summary className="cursor-pointer font-medium">
                  How to save a report
                </summary>
                <ol className="mt-2 list-decimal space-y-1 pl-4 text-muted-foreground">
                  <li>
                    Open the page in desktop Chrome. Right-click and choose
                    Inspect.
                  </li>
                  <li>
                    In Lighthouse, select Navigation, Performance and a device.
                    Run the audit.
                  </li>
                  <li>
                    Open the report menu, choose Save as JSON, then open the
                    saved file here.
                  </li>
                </ol>
              </details>
            </div>
            <input
              accept=".json,application/json"
              hidden
              onChange={(e) => {
                const report = e.currentTarget.files?.[0]
                e.currentTarget.value = ''
                if (report) {
                  inspect(report)
                }
              }}
              ref={file}
              type="file"
            />
            <Button
              disabled={busy}
              onClick={() => file.current?.click()}
              variant="outline"
            >
              <FileJsonIcon />
              Open JSON report
            </Button>
          </div>
        </div>
        <div className="mt-5 text-sm" role="status">
          {busy ? 'Checking image delivery…' : null}
          {error ? <p className="text-destructive">{error}</p> : null}
          {result ? (
            <p className="font-medium">
              Audit complete for {result.host}{' '}
              {result.device && ` · ${result.device}`}
            </p>
          ) : null}
        </div>
        {result ? (
          <section className="mt-4">
            <div className="grid gap-4 rounded-xl border bg-muted/30 p-5 sm:grid-cols-3">
              {[
                ['Potential savings', humanBytes(result.savings)],
                ['Flagged images', result.images.length],
                [
                  'Page LCP (lab)',
                  result.lcp === undefined
                    ? 'Unavailable'
                    : `${(result.lcp / 1000).toFixed(2)} s`,
                ],
              ].map(([label, value]) => (
                <div key={label}>
                  <p className="text-muted-foreground text-sm">{label}</p>
                  <p className="font-semibold text-2xl tracking-tight">
                    {value}
                  </p>
                </div>
              ))}
            </div>
            <p className="my-4 text-muted-foreground text-xs">
              Lighthouse estimates for this page load. Actual savings depend on
              the delivered image and quality settings. Page LCP measures the
              largest visible content and may include text.
            </p>
            {result.images.length === 0 ? (
              <p>
                Lighthouse flagged no image delivery opportunities in this run.
                Check the other device size and pages with galleries.
              </p>
            ) : (
              <>
                <h2 className="font-semibold text-xl">Where to start</h2>
                <ol className="divide-y">
                  {result.images.slice(0, limit).map((item) => (
                    <li className="py-4" key={item.index}>
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <span className="min-w-0 font-mono text-sm [overflow-wrap:anywhere]">
                          {item.name}
                        </span>
                        <strong className="text-foreground text-sm">
                          Save up to {humanBytes(item.savings)} of{' '}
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
                {limit < result.images.length ? (
                  <Button
                    onClick={() => setLimit(limit + 10)}
                    variant="outline"
                  >
                    Show more images
                  </Button>
                ) : null}
              </>
            )}
            <div className="mt-6 rounded-xl border p-5">
              <h2 className="font-semibold text-lg">Verify your fix</h2>
              <p className="mt-2 mb-4 text-sm">
                Match responsive widths to the actual layout, try WebP or AVIF,
                then rerun the same page and device. Compare the image visually
                before keeping the change.
              </p>
              <a className={buttonVariants()} href="/docs/frameworks">
                Choose your framework <ArrowRightIcon />
              </a>
            </div>
          </section>
        ) : null}
        <div className="mt-8 flex flex-wrap gap-6 text-sm">
          <Link
            className="underline underline-offset-4"
            to="/image-cdn-cost-calculator"
          >
            Model your delivery costs
          </Link>
          <a
            className="underline underline-offset-4"
            href="/docs/frameworks/image-audit"
          >
            Check rendered HTML in CI
          </a>
          <Link
            className="underline underline-offset-4"
            to="/self-hosted-image-cdn"
          >
            Explore self-hosting
          </Link>
        </div>
      </main>
      <SiteFooter />
    </div>
  )
}
