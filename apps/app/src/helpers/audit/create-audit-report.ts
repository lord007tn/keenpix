import type { readImageAudit } from '@/helpers/audit/read-image-audit'
import { humanBytes } from '@/shared/format'

const MAX_IMAGES = 25
const PATH_SEPARATOR = /\/|%(?:25)*2f/i
// Only plain file names pass. Encoded delimiters such as %3D or %26 can carry
// tokens, so just encoded spaces and non-ASCII letters are accepted.
const PLAIN_IMAGE_FILE =
  /^(?:[\w.~-]|%20|%[89a-f][\da-f]){1,100}\.(?:avif|bmp|gif|ico|jpe?g|png|svg|tiff?|webp)$/i
const EMBEDDED_URL = /\b(?:https?:\/\/|data:)\S+/gi
const MARKDOWN_SYNTAX = /[\\`*_<>[\]#|]/g
const WHITESPACE = /\s+/g

/** Builds a Markdown report that is safe to share: no page path, image path or query string. */
export function createAuditReport(
  runs: {
    label: string
    audit?: ReturnType<typeof readImageAudit>
  }[],
  date: string,
) {
  const sections = runs.map(({ label, audit }) => {
    if (!audit) {
      return `## ${label}\n\nThis audit did not finish, so it has no results here.`
    }
    const images = audit.images.slice(0, MAX_IMAGES).map((image, position) => {
      const [host, ...path] = image.name.split(PATH_SEPARATOR)
      const file = path.at(-1) ?? ''
      let name = host
      if (path.length > 0) {
        name = PLAIN_IMAGE_FILE.test(file)
          ? `\`${file}\` on ${host}`
          : `Image on ${host} (path hidden)`
      }
      const reasons = image.reasons.map(
        (reason) =>
          `\n  - ${reason
            .replace(EMBEDDED_URL, '(URL removed)')
            .replace(WHITESPACE, ' ')
            .replace(MARKDOWN_SYNTAX, '\\$&')}`,
      )
      return `- [ ] #${position + 1} ${name}: save up to an estimated ${humanBytes(image.savings)} of ${humanBytes(image.bytes)}${reasons.join('')}`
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
    `Created ${date}. Page paths, image paths and query strings are left out. Image numbers match the order in the audit.`,
    'Savings are Lighthouse estimates of bytes, not a predicted LCP change. LCP was measured in one lab run and may be text instead of an image.',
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
