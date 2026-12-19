import { Link } from '@tanstack/react-router'
import dayjs from 'dayjs'
import {
  ArrowRightIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  DownloadIcon,
  FileJsonIcon,
  ScanSearchIcon,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Button, buttonVariants } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Spinner } from '@/components/ui/spinner'
import { AuditResult } from '@/features/audit/audit-result'
import { SiteFooter, SiteHeader } from '@/features/blog/blog-chrome'
import { createAuditReport } from '@/helpers/audit/create-audit-report'
import {
  type ImageAuditResult,
  readImageAudit,
} from '@/helpers/audit/read-image-audit'
import { cn } from '@/lib/cn/utils'

const LOCAL_FALLBACK = 'or open a local Lighthouse report.'
const DEVICES = { mobile: 'Mobile', desktop: 'Desktop' }

type Device = keyof typeof DEVICES
type AuditRun = { source: Device | 'local' } & (
  | { status: 'pending' }
  | { status: 'done'; audit: ImageAuditResult }
  | { status: 'error'; error: string }
)

export function ImageAudit() {
  const [runs, setRuns] = useState<AuditRun[]>([])
  const [formError, setFormError] = useState('')
  const file = useRef<HTMLInputElement>(null)
  const results = useRef<HTMLElement>(null)
  const page = useRef('')
  // Only the current request may write results. Cancel and unmount clear it.
  const request = useRef<AbortController>(undefined)
  const busy = runs.some((run) => run.status === 'pending')
  const labeledRuns = runs.map((run) => {
    const audit = run.status === 'done' ? run.audit : undefined
    let label = 'Local report'
    if (run.source !== 'local') {
      label = DEVICES[run.source]
    } else if (audit?.device) {
      label = `Local report, ${audit.device}`
    }
    return { ...run, audit, label }
  })
  const hasResult = labeledRuns.some((run) => run.audit)

  useEffect(
    () => () => {
      request.current?.abort()
      request.current = undefined
    },
    [],
  )

  async function auditDevices(devices: Device[]) {
    const controller = new AbortController()
    request.current = controller
    // The control that started this is disabled or removed, so keep focus here.
    results.current?.focus({ preventScroll: true })
    const timer = setTimeout(() => controller.abort(), 90_000)
    await Promise.all(
      devices.map(async (source) => {
        const endpoint = new URL(
          'https://www.googleapis.com/pagespeedonline/v5/runPagespeed',
        )
        endpoint.searchParams.set('url', page.current)
        endpoint.searchParams.set('strategy', source)
        endpoint.searchParams.set('locale', 'en')
        let error = `Could not reach Google PageSpeed. Check your connection and retry, ${LOCAL_FALLBACK}`
        let audit: ImageAuditResult | undefined
        try {
          const response = await fetch(endpoint, {
            credentials: 'omit',
            referrerPolicy: 'no-referrer',
            signal: controller.signal,
          })
          if (response.ok) {
            error = `PageSpeed returned no usable image data for this run. Retry, ${LOCAL_FALLBACK}`
            audit = readImageAudit(await response.json()).audit
          } else if (response.status === 429) {
            error = `Google’s public audit quota is full. Try later, ${LOCAL_FALLBACK}`
          } else {
            error = `PageSpeed could not analyze this address. Check that the page is public, ${LOCAL_FALLBACK}`
          }
        } catch {
          if (controller.signal.aborted) {
            error = `PageSpeed did not finish within 90 seconds. Retry, ${LOCAL_FALLBACK}`
          }
        }
        if (request.current !== controller) {
          return
        }
        const finished: AuditRun = audit
          ? { source, status: 'done', audit }
          : { source, status: 'error', error }
        setRuns((current) =>
          current.map((run) => (run.source === source ? finished : run)),
        )
      }),
    )
    clearTimeout(timer)
  }

  function submitPage(input: FormData) {
    setFormError('')
    setRuns([])
    const value = String(input.get('page')).trim()
    if (!URL.canParse(value)) {
      setFormError('Enter the full public URL including https://.')
      return
    }
    const url = new URL(value)
    if (
      !['https:', 'http:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !url.hostname.includes('.')
    ) {
      setFormError(
        'Enter a public HTTP or HTTPS address without credentials, query parameters or fragments. For other pages, use a local report.',
      )
      return
    }
    page.current = url.href
    const choice = input.get('device')
    const devices = (['mobile', 'desktop'] as const).filter(
      (device) => choice === 'both' || choice === device,
    )
    setRuns(devices.map((source) => ({ source, status: 'pending' })))
    auditDevices(devices)
  }

  function retryDevice(source: Device) {
    setRuns((current) =>
      current.map((run) =>
        run.source === source ? { source, status: 'pending' } : run,
      ),
    )
    auditDevices([source])
  }

  function cancelAudit() {
    request.current?.abort()
    request.current = undefined
    results.current?.focus({ preventScroll: true })
    setRuns((current) =>
      current.map((run) =>
        run.status === 'pending'
          ? { ...run, status: 'error', error: 'Canceled before it finished.' }
          : run,
      ),
    )
  }

  async function openReports(files: File[]) {
    const controller = new AbortController()
    request.current = controller
    setFormError('')
    setRuns([{ source: 'local', status: 'pending' }])
    results.current?.focus({ preventScroll: true })
    let finished: AuditRun[]
    try {
      if (files.length > 2) {
        throw new Error('Choose one report or a mobile and desktop pair.')
      }
      if (files.some((report) => report.size > 20 * 1024 * 1024)) {
        throw new Error('Each JSON report must be 20 MB or smaller.')
      }
      // Read sequentially so two large raw JSON strings need not coexist.
      const reports: ReturnType<typeof readImageAudit>[] = []
      for (const report of files) {
        reports.push(readImageAudit(JSON.parse(await report.text())))
      }
      if (reports.length === 2) {
        const [first, second] = reports
        if (
          first.page !== second.page ||
          !first.audit.device ||
          !second.audit.device ||
          first.audit.device === second.audit.device
        ) {
          throw new Error(
            'Choose a mobile report and a desktop report for the same final page URL, or open one report at a time.',
          )
        }
        if (first.audit.device === 'desktop') {
          reports.reverse()
        }
      }
      finished = reports.map(({ audit }) => ({
        source: 'local',
        status: 'done',
        audit,
      }))
    } catch (e) {
      let error = 'Could not read this file. Choose it again.'
      if (e instanceof SyntaxError) {
        error =
          'This file is not valid JSON. Save the Lighthouse report as JSON instead of HTML.'
      } else if (e instanceof Error && e.name === 'Error') {
        error = e.message
      }
      finished = [{ source: 'local', status: 'error', error }]
    }
    if (request.current === controller) {
      setRuns(finished)
    }
  }

  function downloadReport() {
    const date = dayjs().format('YYYY-MM-DD')
    const url = URL.createObjectURL(
      new Blob([createAuditReport(labeledRuns, date)], {
        type: 'text/markdown;charset=utf-8',
      }),
    )
    const link = document.createElement('a')
    link.href = url
    link.download = `image-audit-${date}.md`
    link.click()
    // Safari reads the blob after click() returns.
    setTimeout(() => URL.revokeObjectURL(url), 1000)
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
            noValidate
            onSubmit={(event) => {
              event.preventDefault()
              submitPage(new FormData(event.currentTarget))
            }}
          >
            <Label htmlFor="page">Public page URL</Label>
            <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
              <Input
                aria-describedby={formError ? 'page-error notice' : 'notice'}
                aria-invalid={formError ? true : undefined}
                autoComplete="off"
                disabled={busy}
                id="page"
                name="page"
                placeholder="https://example.com"
                required
                type="url"
              />
              <Button disabled={busy} type="submit">
                Analyze page <ArrowRightIcon />
              </Button>
            </div>
            {formError ? (
              <p
                className="text-destructive text-sm"
                id="page-error"
                role="alert"
              >
                {formError}
              </p>
            ) : null}
            <fieldset className="flex flex-wrap gap-2" disabled={busy}>
              <legend className="mb-2 font-medium text-sm">Device</legend>
              {[
                ['mobile', 'Mobile'],
                ['desktop', 'Desktop'],
                ['both', 'Mobile and desktop'],
              ].map(([value, label]) => (
                <label
                  className="flex min-h-10 cursor-pointer items-center gap-2 rounded-md border bg-background px-3 text-sm has-disabled:cursor-not-allowed has-checked:border-primary has-disabled:opacity-60"
                  key={value}
                >
                  <input
                    className="accent-primary"
                    defaultChecked={value === 'mobile'}
                    name="device"
                    type="radio"
                    value={value}
                  />
                  {label}
                </label>
              ))}
            </fieldset>
            <p
              className="text-muted-foreground text-xs leading-relaxed"
              id="notice"
            >
              Analyze page sends this URL to Google PageSpeed Insights. Use
              public pages only. A run can take up to 90 seconds and depends on
              the shared Google quota. Mobile and desktop together use two runs.
            </p>
          </form>
          <div className="flex flex-wrap items-center justify-between gap-4 border-t bg-muted/30 p-5 sm:p-6">
            <div className="max-w-lg text-sm">
              <strong>Keep the audit local</strong>
              <p className="mt-1 text-muted-foreground">
                In Chrome DevTools, run Lighthouse with Performance selected.
                Save the JSON and open one report or a mobile and desktop pair
                for the same page. Both files stay in your browser.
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
              multiple
              onChange={(e) => {
                const files = Array.from(e.currentTarget.files ?? [])
                e.currentTarget.value = ''
                if (files.length > 0) {
                  openReports(files)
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
              Open JSON reports
            </Button>
          </div>
        </div>
        <section
          aria-label="Audit results"
          className="mt-6 outline-none"
          ref={results}
          tabIndex={-1}
        >
          <div className="space-y-2 text-sm" role="status">
            {labeledRuns.map((run) => (
              <p className="flex items-start gap-2" key={run.label}>
                {run.status === 'pending' ? (
                  <Spinner aria-hidden className="mt-0.5 shrink-0" />
                ) : null}
                {run.status === 'done' ? (
                  <CircleCheckIcon className="mt-0.5 size-4 shrink-0" />
                ) : null}
                {run.status === 'error' ? (
                  <CircleAlertIcon className="mt-0.5 size-4 shrink-0 text-destructive" />
                ) : null}
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  <strong className="font-medium">{run.label}:</strong>{' '}
                  {run.status === 'pending' ? 'checking image delivery…' : null}
                  {run.status === 'done'
                    ? `audit complete for ${run.audit?.host}`
                    : null}
                  {run.status === 'error' ? (
                    <span className="text-destructive">{run.error}</span>
                  ) : null}
                </span>
              </p>
            ))}
          </div>
          <div className="mt-3 flex flex-wrap gap-2 empty:hidden">
            {busy && runs[0].source !== 'local' ? (
              <Button onClick={cancelAudit} variant="outline">
                Cancel
              </Button>
            ) : null}
            {busy
              ? null
              : runs.map(({ source, status }) =>
                  status === 'error' && source !== 'local' ? (
                    <Button
                      key={source}
                      onClick={() => retryDevice(source)}
                      variant="outline"
                    >
                      Retry {source}
                    </Button>
                  ) : null,
                )}
            {hasResult && !busy ? (
              <Button
                aria-describedby="download-notice"
                onClick={downloadReport}
                variant="outline"
              >
                <DownloadIcon />
                Download report
              </Button>
            ) : null}
          </div>
          {hasResult ? (
            <>
              {busy ? null : (
                <p
                  className="mt-2 text-muted-foreground text-xs"
                  id="download-notice"
                >
                  A Markdown checklist for your team, created in your browser.
                  It includes host names and image numbers. File names, paths,
                  query strings and notes stay in this tab.
                </p>
              )}
              <div
                className={cn(
                  'mt-6 grid gap-8',
                  runs.length > 1 && 'lg:grid-cols-2',
                )}
              >
                {labeledRuns.map((run) =>
                  run.audit ? (
                    <AuditResult
                      audit={run.audit}
                      key={run.label}
                      label={
                        run.audit.device && run.source === 'local'
                          ? DEVICES[run.audit.device]
                          : run.label
                      }
                    />
                  ) : null,
                )}
              </div>
              <p className="mt-6 text-muted-foreground text-xs leading-relaxed">
                Lighthouse estimates how many bytes you could save. The effect
                on page speed depends on which images load first. The largest
                visible element measured in the lab may be text or an image.
                {runs.length > 1
                  ? ' Mobile and desktop are separate page loads. The same image can appear in both, so do not add their savings together.'
                  : null}
              </p>
              <div className="mt-6 rounded-xl border p-5">
                <h2 className="font-semibold text-lg">Verify your fix</h2>
                <p className="mt-2 mb-4 text-sm">
                  Match responsive widths to the actual layout, try WebP or
                  AVIF, then rerun the same page and device. Compare the image
                  visually before keeping the change.
                </p>
                <a className={buttonVariants()} href="/docs/frameworks">
                  Choose your framework <ArrowRightIcon />
                </a>
              </div>
            </>
          ) : null}
        </section>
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
