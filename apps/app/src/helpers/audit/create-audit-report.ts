import type { ImageAuditResult } from '@/helpers/audit/read-image-audit'
import { humanBytes } from '@/shared/format'

const MAX_IMAGES = 25

// Keep free-form reasons and filenames out of the exported checklist. Both
// can contain private paths, credentials or opaque identifiers.
export function createAuditReport(
  runs: {
    label: string
    audit?: ImageAuditResult
  }[],
  date: string,
) {
  const sections = runs.map(({ label, audit }) => {
    if (!audit) {
      return `## ${label}\n\nThis audit did not finish, so it has no results here.`
    }
    const images = audit.images.slice(0, MAX_IMAGES).map((image, position) => {
      const host = image.name.split('/', 1)[0]
      return `- [ ] #${position + 1} ${host} (Lighthouse item ${image.index + 1}) — estimated savings of ${humanBytes(image.savings)} from ${humanBytes(image.bytes)}`
    })
    if (audit.images.length > MAX_IMAGES) {
      images.push(
        `\n${audit.images.length - MAX_IMAGES} more flagged images are not listed.`,
      )
    }
    return [
      `## ${label}`,
      [
        `- Site: ${audit.host}`,
        `- Estimated image savings: ${humanBytes(audit.savings)}`,
        `- Measured page LCP (lab): ${audit.lcp === undefined ? 'Unavailable' : `${(audit.lcp / 1000).toFixed(2)} s`}`,
        `- Flagged images: ${audit.images.length}`,
      ].join('\n'),
      images.length > 0
        ? `### Fix first\n\n${images.join('\n')}`
        : 'Lighthouse flagged no image delivery opportunities in this run.',
    ].join('\n\n')
  })
  return `${[
    '# Image audit',
    `Created ${date}. Image numbers match the ranked results on screen. Lighthouse item numbers refer to the original order in the image delivery insight. The checklist includes host names and omits paths, file names, queries and free-form notes.`,
    'Savings are estimates of the bytes you could avoid transferring. LCP was measured in one lab run and may be text instead of an image.',
    ...(runs.length > 1
      ? [
          'Each device is a separate page load. The same image can appear under both, so do not add their savings together.',
        ]
      : []),
    ...sections,
    '## Verify each fix',
    [
      '1. Match the image width to the size it has in the layout.',
      '2. Try WebP or AVIF and compare the image visually.',
      '3. Audit the same page and device again.',
    ].join('\n'),
  ].join('\n\n')}\n`
}
