import { z } from 'zod'

const ENCODED_QUERY = /%(?:25)*3f/i
const bytes = z.number().nonnegative().max(Number.MAX_SAFE_INTEGER)
const lighthouse = z.object({
  finalDisplayedUrl: z.string().optional(),
  finalUrl: z.string().optional(),
  requestedUrl: z.string().optional(),
  configSettings: z
    .object({
      formFactor: z.enum(['mobile', 'desktop']).optional().catch(undefined),
    })
    .optional(),
  runtimeError: z.unknown().optional(),
  audits: z.object({
    'image-delivery-insight': z.object({
      scoreDisplayMode: z.string().optional(),
      details: z
        .object({
          items: z
            .array(
              z.object({
                url: z.string(),
                totalBytes: bytes,
                wastedBytes: bytes,
                subItems: z
                  .object({ items: z.array(z.object({ reason: z.string() })) })
                  .optional(),
              }),
            )
            .max(5000),
        })
        .optional(),
    }),
    'largest-contentful-paint': z
      .object({ numericValue: bytes.optional() })
      .optional(),
  }),
})

export function readImageAudit(input: unknown) {
  const report = lighthouse.safeParse(
    input && typeof input === 'object' && 'lighthouseResult' in input
      ? input.lighthouseResult
      : input,
  )
  if (!report.success || report.data.runtimeError) {
    throw new Error(
      'Choose a completed Lighthouse JSON report with the Improve image delivery insight.',
    )
  }
  const { audits, finalDisplayedUrl, finalUrl, requestedUrl, configSettings } =
    report.data
  const page = finalDisplayedUrl ?? finalUrl ?? requestedUrl
  const insight = audits['image-delivery-insight']
  if (
    !(
      page &&
      URL.canParse(page) &&
      ['http:', 'https:'].includes(new URL(page).protocol) &&
      insight.details
    ) ||
    ['error', 'notApplicable'].includes(insight.scoreDisplayMode ?? '')
  ) {
    throw new Error(
      'Image delivery data is unavailable. Run a new Performance audit in Chrome and save the JSON report.',
    )
  }
  const images = insight.details.items
    .map((item, index) => {
      const url = URL.canParse(item.url) ? new URL(item.url) : null
      const name =
        url && (url.protocol === 'https:' || url.protocol === 'http:')
          ? url.hostname + url.pathname.split(ENCODED_QUERY)[0].slice(0, 250)
          : 'Embedded image'
      return {
        index,
        name,
        bytes: item.totalBytes,
        savings: item.wastedBytes,
        reasons: item.subItems?.items.map((i) => i.reason.slice(0, 500)) ?? [],
      }
    })
    .sort((a, b) => b.savings - a.savings)
  // Compare the full final URL locally, but keep it out of UI and export data.
  const url = new URL(page)
  return {
    page: url.href,
    audit: {
      host: url.hostname,
      device: configSettings?.formFactor,
      lcp: audits['largest-contentful-paint']?.numericValue,
      images,
      savings: images.reduce((sum, item) => sum + item.savings, 0),
    },
  }
}

export type ImageAuditResult = ReturnType<typeof readImageAudit>['audit']
