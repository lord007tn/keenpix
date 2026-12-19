// Causes follow the errors the transform service records. Signature, plan and
// unknown-project rejections happen before a request reaches these analytics.
export const STATUS_ADVICE: Record<
  string,
  { title: string; body: string; verify: string } | undefined
> = {
  '400': {
    title: 'Invalid source URLs',
    body: 'The source image URL was malformed or did not use http or https. Check how your site builds and encodes image URLs.',
    verify: 'Load a corrected image URL and confirm it returns 200.',
  },
  '403': {
    title: 'Blocked image sources',
    body: 'The source host may be missing from the project’s allowed origins, or it may resolve to a private address. Add a host only if you recognize and trust it.',
    verify: 'Load an affected image again and confirm it returns 200.',
  },
  '413': {
    title: 'Source images too large',
    body: 'A source or watermark file exceeded the size limit. Replace it with a smaller file.',
    verify: 'Load the replaced image and confirm it returns 200.',
  },
  '500': {
    title: 'Unexpected Keenpix errors',
    body: 'Keenpix failed for a reason it could not classify, so this status does not identify a cause. Retry an affected image. If it keeps failing, check the transform logs if you self-host, or contact support.',
    verify: 'Load an affected image again and confirm it returns 200.',
  },
  '502': {
    title: 'Source images could not be used',
    body: 'Open the original image URL and any watermark URL directly. Check for missing files, access errors, redirect loops or invalid images.',
    verify:
      'Once the original opens as an image, load it through Keenpix and confirm it returns 200.',
  },
  '503': {
    title: 'Image processing was busy',
    body: 'Keenpix ran out of transform capacity. Retry after a few seconds. If this repeats, reduce the number of distinct widths, qualities and formats. Prewarm popular variants outside peak hours.',
    verify:
      'Load an affected image again and confirm it returns 200, then check this status after your next busy period.',
  },
  '504': {
    title: 'Image sources timed out',
    body: 'A source or watermark image took too long to arrive. Check the response time and file size of the original URL.',
    verify:
      'Once the original loads quickly, load it through Keenpix and confirm it returns 200.',
  },
}
