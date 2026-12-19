import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { parseTransformParams } from '../../packages/transform/src/params.ts'
import { parseSrcset } from './parse-srcset.mjs'

// jsdom is already installed for the app's tests. It does not run scripts or
// load subresources unless explicitly configured to do so.
const { JSDOM, VirtualConsole } = createRequire(
  new URL('../../apps/app/package.json', import.meta.url),
)('jsdom')

const deliveryPathPattern = /^(?:\/p\/([^/]+))?\/img(?:\/(.*))?$/
const leadingSlashesPattern = /^\/+/
const whitespacePattern = /\s+/
const autoSizesPattern = /^auto(?:\s*,|$)/
const knownFormats = new Set([
  'auto',
  'avif',
  'gif',
  'heif',
  'jpeg',
  'png',
  'svg',
  'tiff',
  'webp',
])
const prewarmAutoAccept = 'image/avif,image/webp,image/*'
const queryPattern = /[?#].*$/s

// Names an element by the image it shows rather than its position, so edits
// elsewhere keep its findings stable. Queries are dropped: signatures rotate.
function anchorOf(element, set) {
  const { image } = set.candidates[0]
  const source = image.source ?? ''
  const parsed = URL.parse(source)
  const stableSource = parsed
    ? `${parsed.protocol}//${parsed.host}${parsed.pathname}`
    : source.replace(queryPattern, '')
  return `${element.localName}\n${image.projectId ?? ''}\n${stableSource}`
}

function readKeenpixUrl(url, hosts) {
  const match = deliveryPathPattern.exec(url.pathname)
  if (!(match && ['http:', 'https:'].includes(url.protocol))) {
    return
  }
  const projectId = match[1] ?? url.searchParams.get('project')
  if (!(projectId || hosts.includes(url.hostname))) {
    return
  }
  // Match the transform service: cache keys use this exact decoded string.
  let source = (match[2] ?? '').replace(leadingSlashesPattern, '')
  try {
    source = decodeURIComponent(source)
  } catch {
    // The service also keeps malformed escapes as written.
  }
  return {
    href: url.href,
    params: url.searchParams,
    projectId,
    source: source || url.searchParams.get('url'),
  }
}

function resolveTransform(params, accept, project) {
  const options = parseTransformParams(params, accept, {
    autoFormat: project.autoFormat ?? true,
    defaultDpr: project.defaultDpr ?? 1,
    defaultFit: project.defaultFit ?? 'cover',
    defaultQuality: project.defaultQuality ?? 75,
    maxWidth: project.maxWidth ?? null,
  })
  // A value that moves with the fallback depends on an unknown project default.
  const alternate = parseTransformParams(params, accept, {
    autoFormat: project.autoFormat ?? true,
    defaultDpr: project.defaultDpr ?? 2,
    defaultFit: project.defaultFit ?? 'contain',
    defaultQuality: project.defaultQuality ?? 76,
    maxWidth: project.maxWidth ?? null,
  })
  return {
    options,
    unknownDefaults: ['dpr', 'fit', 'quality'].filter(
      (key) => options[key] !== alternate[key],
    ),
  }
}

function resolvePrewarm(prewarm, project) {
  const variants = prewarm.widths.flatMap((width) =>
    prewarm.formats.map((format) => {
      const params = new URLSearchParams({ fmt: format, w: String(width) })
      for (const [key, param] of [
        ['quality', 'q'],
        ['fit', 'fit'],
        ['dpr', 'dpr'],
      ]) {
        if (prewarm[key] !== undefined) {
          params.set(param, String(prewarm[key]))
        }
      }
      return resolveTransform(
        params,
        format === 'auto' ? prewarmAutoAccept : '',
        project,
      )
    }),
  )
  return {
    formats: [...new Set(variants.map(({ options }) => options.format))],
    sources: prewarm.sources,
    transform: variants[0],
    widths: [...new Set(variants.map(({ options }) => options.width))],
  }
}

function auditCandidates(set, project, report) {
  const mismatchedWidths = new Set()
  let hasAutomaticSize = false
  let hasInvalidFormat = false
  let hasUnboundedSize = false
  let hasWrongType = false
  for (const { descriptorWidth, image } of set.candidates) {
    const { params } = image
    const { options } = resolveTransform(params, '', project)
    const format = params.get('fmt')
    const automatic = params.get('w') === 'auto' || params.get('dpr') === 'auto'
    hasAutomaticSize ||= automatic
    hasInvalidFormat ||= Boolean(format) && !knownFormats.has(format)
    hasUnboundedSize ||= !(
      automatic ||
      options.width ||
      options.height ||
      options.extract ||
      options.format === 'svg'
    )
    hasWrongType ||= Boolean(
      set.type &&
        format &&
        format !== 'auto' &&
        knownFormats.has(format) &&
        set.type !== (format === 'svg' ? 'image/svg+xml' : `image/${format}`),
    )
    // Rotation and padding change the encoded width after resizing.
    if (
      descriptorWidth &&
      !automatic &&
      options.width &&
      !options.rotate &&
      !options.extend &&
      options.width * options.dpr !== descriptorWidth
    ) {
      mismatchedWidths.add(
        `${descriptorWidth}w requests ${options.width * options.dpr}px`,
      )
    }
  }
  if (mismatchedWidths.size) {
    report(
      'srcset-width-mismatch',
      'warning',
      `Width descriptors disagree with the Keenpix URL: ${[...mismatchedWidths].join(', ')}.`,
      'Make each w descriptor equal the delivered width: w multiplied by dpr, after the project width cap.',
    )
  }
  if (hasUnboundedSize) {
    report(
      'missing-transform-size',
      'warning',
      'A Keenpix URL sets no width, height, or crop, so it can deliver the full source dimensions.',
      'Set w to the largest size this slot needs.',
    )
  }
  if (hasInvalidFormat) {
    report(
      'invalid-format',
      'warning',
      'A Keenpix URL has an unsupported fmt value, which is treated as auto.',
      'Use auto, avif, webp, jpeg, png, gif, heif, tiff, or svg. JPEG is spelled jpeg.',
    )
  }
  if (hasWrongType) {
    report(
      'source-type-mismatch',
      'warning',
      'The source element type differs from the explicit fmt in its URL.',
      'Make the type attribute and fmt agree, or use one img with fmt=auto.',
    )
  }
  if (hasAutomaticSize) {
    report(
      'client-hints-required',
      'info',
      'A Keenpix URL uses w=auto or dpr=auto, so its size depends on Client Hints.',
      'Check hint delegation and browser support, or use numeric widths with srcset and sizes.',
    )
  }
}

function auditPrewarm(set, prewarm, project, usedWidths, report) {
  const missingFormats = new Set()
  const missingWidths = new Set()
  const mismatchedOptions = new Set()
  const unknownDefaults = new Set()
  let hasAutomaticSize = false
  let hasNoWidth = false
  for (const { image } of set.candidates) {
    const { params } = image
    if (params.get('w') === 'auto' || params.get('dpr') === 'auto') {
      hasAutomaticSize = true
      continue
    }
    // AVIF-capable browsers are the only ones that select an AVIF source.
    const accepts =
      set.type === 'image/avif' ? ['image/avif'] : ['image/avif', 'image/webp']
    for (const accept of accepts) {
      const page = resolveTransform(params, accept, project)
      if (!prewarm.formats.includes(page.options.format)) {
        missingFormats.add(page.options.format)
      }
      if (!page.options.width) {
        hasNoWidth = true
      } else if (prewarm.widths.includes(page.options.width)) {
        usedWidths.add(page.options.width)
      } else {
        missingWidths.add(page.options.width)
      }
      for (const [key, value] of Object.entries(page.options)) {
        if (key === 'format' || key === 'width') {
          continue
        }
        const pageUnknown = page.unknownDefaults.includes(key)
        const prewarmUnknown = prewarm.transform.unknownDefaults.includes(key)
        if (pageUnknown !== prewarmUnknown) {
          unknownDefaults.add(key)
        } else if (
          !pageUnknown &&
          JSON.stringify(value) !==
            JSON.stringify(prewarm.transform.options[key])
        ) {
          mismatchedOptions.add(
            ['dpr', 'fit', 'quality'].includes(key)
              ? `${key} (page ${value}, prewarm ${prewarm.transform.options[key]})`
              : key,
          )
        }
      }
    }
  }
  if (missingWidths.size || hasNoWidth) {
    const details = [...missingWidths]
      .sort((a, b) => a - b)
      .map((width) => `${width}px`)
    if (hasNoWidth) {
      details.push('no fixed width')
    }
    report(
      'prewarm-width-missing',
      'warning',
      `Requested widths are not prewarmed: ${details.join(', ')}.`,
      'Use the same width list for srcset and prewarm.',
    )
  }
  if (missingFormats.size) {
    report(
      'prewarm-format-missing',
      'warning',
      `Requested formats are not prewarmed: ${[...missingFormats].join(', ')}.`,
      'For fmt=auto with auto-format enabled, prewarm both avif and webp. A prewarm format of auto creates one variant, not every negotiated format.',
    )
  }
  if (mismatchedOptions.size) {
    report(
      'prewarm-options-mismatch',
      'warning',
      `These transform options create different cache entries: ${[...mismatchedOptions].join(', ')}.`,
      'Match quality, fit, and dpr. Prewarm cannot create variants that use other transform options.',
    )
  }
  if (unknownDefaults.size) {
    report(
      'prewarm-default-unknown',
      'info',
      `Cannot compare ${[...unknownDefaults].join(', ')} because one side uses an unknown project default.`,
      'Pass the project settings with --project, or set the value in both places.',
    )
  }
  if (hasAutomaticSize) {
    report(
      'prewarm-size-unverified',
      'info',
      'Automatic width or DPR cannot be compared with fixed prewarm sizes.',
      'Use numeric widths when the first request must hit a prewarmed variant.',
    )
  }
}

function readSourceSet(owner, hosts) {
  const preload = owner.localName === 'link'
  const parsed = parseSrcset(
    owner.getAttribute(preload ? 'imagesrcset' : 'srcset') ?? '',
  )
  const responsive = parsed.candidates.length > 0
  const usesWidths = parsed.candidates.some(({ width }) => width)
  const fallback =
    owner.localName === 'source'
      ? null
      : owner.getAttribute(preload ? 'href' : 'src')
  if (
    fallback &&
    !usesWidths &&
    !parsed.candidates.some(({ density }) => density === 1)
  ) {
    parsed.candidates.push({ url: fallback, density: 1 })
  }

  // Compare all selectable URLs, even if only some use Keenpix. For duplicate
  // descriptors the browser uses the first candidate.
  const mapping = new Map()
  const candidates = []
  for (const { url, width, density } of parsed.candidates) {
    const descriptor = width ? `${width}w` : `${density}x`
    if (mapping.has(descriptor)) {
      continue
    }
    const resolved = URL.parse(url, owner.baseURI)
    mapping.set(descriptor, resolved?.href ?? url)
    const image = resolved && readKeenpixUrl(resolved, hosts)
    if (image) {
      candidates.push({ descriptorWidth: width, image })
    }
  }
  return {
    candidates,
    invalid:
      parsed.invalidCount > 0 ||
      mapping.size !== parsed.candidates.length ||
      (usesWidths && parsed.candidates.some(({ width }) => !width)),
    mapping,
    responsive,
    usesWidths,
  }
}

function auditPreloads(document, images, hosts, addFinding) {
  for (const link of document.querySelectorAll(
    'link[rel][href], link[rel][imagesrcset]',
  )) {
    const relations = link.rel.toLowerCase().split(whitespacePattern)
    if (
      !relations.includes('preload') ||
      link.getAttribute('as')?.trim().toLowerCase() !== 'image'
    ) {
      continue
    }
    const preload = readSourceSet(link, hosts)
    if (!preload.candidates.length) {
      continue
    }
    const urls = new Set(preload.candidates.map(({ image }) => image.href))
    const overlaps = images.flatMap((image) =>
      image.sets
        .filter((set) =>
          set.candidates.some((candidate) => urls.has(candidate.image.href)),
        )
        .map((set) => ({ ...set, lazy: image.lazy })),
    )
    if (!overlaps.length) {
      addFinding(
        link,
        'preload-unused',
        'warning',
        'This image preload does not match any Keenpix candidate on the page.',
        'Remove the preload or use exactly the same URL and parameters as the image.',
      )
      continue
    }
    const matches = preload.responsive
      ? overlaps.filter(
          ({ mapping }) =>
            mapping.size === preload.mapping.size &&
            [...mapping].every(
              ([descriptor, href]) => preload.mapping.get(descriptor) === href,
            ),
        )
      : overlaps
    if (!matches.length) {
      addFinding(
        link,
        'preload-srcset-mismatch',
        'warning',
        'The preload and image use different responsive URLs or descriptors.',
        'Copy the full image srcset to imagesrcset and match the fallback URL.',
      )
      continue
    }
    const imageSizes = (link.getAttribute('imagesizes') ?? '')
      .trim()
      .replace(/\s+/g, ' ')
    const sameSizes = preload.usesWidths
      ? matches.filter(({ sizes }) => sizes === imageSizes)
      : matches
    if ((sameSizes.length ? sameSizes : matches).every(({ lazy }) => lazy)) {
      addFinding(
        link,
        'preload-lazy-conflict',
        'warning',
        'This preload targets an image that uses loading="lazy".',
        'Remove the preload, or remove lazy loading if the image is the main visible image.',
      )
    }
    if (!preload.responsive && matches.every(({ responsive }) => responsive)) {
      addFinding(
        link,
        'preload-not-responsive',
        'warning',
        'This preload requests one size while the matching image uses srcset.',
        'Copy srcset and sizes to imagesrcset and imagesizes on the preload.',
      )
    }
    if (!sameSizes.length) {
      addFinding(
        link,
        'preload-sizes-mismatch',
        'warning',
        'The preload imagesizes value differs from the image sizes value.',
        'Use identical values so the browser selects the same candidate twice.',
      )
    }
  }
}

export function auditHtml(
  html,
  { hosts = [], lcpSelector, prewarm: prewarmInput, project = {} } = {},
) {
  const dom = new JSDOM(html, {
    includeNodeLocations: true,
    url: 'https://image-audit.invalid/',
    virtualConsole: new VirtualConsole(),
  })
  const { document } = dom.window
  const findings = []
  const imageElements = [...document.querySelectorAll('img')].filter(
    (element) => !element.closest('noscript'),
  )
  const anchors = new Map()
  const anchorFor = (element) => {
    if (!element) {
      return 'page'
    }
    if (!anchors.has(element)) {
      const set = readSourceSet(element, hosts)
      anchors.set(
        element,
        set.candidates.length ? anchorOf(element, set) : element.localName,
      )
    }
    return anchors.get(element)
  }
  const addFinding = (element, code, severity, message, fix) => {
    const image = imageElements.indexOf(element)
    const ownerImage =
      image === -1 && element?.localName === 'source'
        ? imageElements.indexOf(element.parentElement.querySelector('img'))
        : image
    findings.push({
      code,
      // A one-way hash, so the report never contains the image source.
      fingerprint: createHash('sha256')
        .update(`${code}\n${anchorFor(element)}`)
        .digest('hex')
        .slice(0, 16),
      fix,
      image: ownerImage === -1 ? null : ownerImage + 1,
      line: element ? (dom.nodeLocation(element)?.startLine ?? null) : null,
      message,
      severity,
    })
  }
  const prewarm = prewarmInput && resolvePrewarm(prewarmInput, project)
  const usedWidths = new Set()
  let prewarmMatches = 0

  const images = imageElements.flatMap((element) => {
    const sources =
      element.parentElement?.localName === 'picture'
        ? [...element.parentElement.children].filter(
            (child) =>
              child.localName === 'source' &&
              child.compareDocumentPosition(element) === 4,
          )
        : []
    const sets = [...sources, element].flatMap((owner) => {
      const set = readSourceSet(owner, hosts)
      return set.candidates.length
        ? [
            {
              ...set,
              owner,
              sizes: (
                owner.getAttribute('sizes') ??
                element.getAttribute('sizes') ??
                ''
              )
                .trim()
                .replace(/\s+/g, ' '),
              type:
                owner === element
                  ? undefined
                  : owner.getAttribute('type')?.trim().toLowerCase(),
            },
          ]
        : []
    })
    for (const set of sets) {
      anchors.set(set.owner, anchorOf(set.owner, set))
    }
    if (sets.length && !anchors.has(element)) {
      anchors.set(element, anchorOf(element, sets[0]))
    }
    return sets.length
      ? [
          {
            element,
            highPriority:
              element.getAttribute('fetchpriority')?.trim().toLowerCase() ===
              'high',
            lazy:
              element.getAttribute('loading')?.trim().toLowerCase() === 'lazy',
            sets,
          },
        ]
      : []
  })

  for (const { element, highPriority, lazy, sets } of images) {
    for (const set of sets) {
      const report = (...finding) => addFinding(set.owner, ...finding)
      if (set.invalid) {
        report(
          'invalid-srcset',
          'warning',
          'The srcset contains an invalid candidate or mixes width and density descriptors.',
          'Give every candidate one width descriptor, or give every candidate one density descriptor.',
        )
      }
      if (set.usesWidths && !set.sizes) {
        report(
          'missing-sizes',
          'warning',
          'Width srcset has no sizes attribute, so browsers assume the image fills the viewport.',
          'Set sizes to the rendered width, for example (min-width: 768px) 50vw, 100vw.',
        )
      }
      if (
        set.usesWidths &&
        autoSizesPattern.test(set.sizes.toLowerCase()) &&
        !lazy
      ) {
        report(
          'auto-sizes-not-lazy',
          'warning',
          'sizes="auto" applies only to lazy-loaded images.',
          'Set explicit sizes for an eager image.',
        )
      }
      auditCandidates(set, project, report)

      if (prewarm) {
        const projectMatches = set.candidates.every(
          ({ image }) =>
            !(project.id && image.projectId) || image.projectId === project.id,
        )
        const covered = {
          ...set,
          candidates: set.candidates.filter(
            ({ image }) =>
              !prewarm.sources || prewarm.sources.includes(image.source),
          ),
        }
        if (!projectMatches) {
          report(
            'prewarm-other-project',
            'info',
            'This image belongs to a different project, so prewarm settings were not compared.',
            'Run the audit again with the settings for that project.',
          )
        } else if (covered.candidates.length) {
          prewarmMatches += 1
          auditPrewarm(covered, prewarm, project, usedWidths, report)
        } else {
          report(
            'prewarm-source-missing',
            'info',
            'This image source is not in the prewarm source list.',
            'Add the source if its first request must be warm.',
          )
        }
      }
    }
    if (lazy && highPriority) {
      addFinding(
        element,
        'priority-conflict',
        'warning',
        'The image has both loading="lazy" and fetchpriority="high".',
        'Keep high priority only for the main visible image and remove lazy loading from it.',
      )
    }
    if (!(element.getAttribute('width') && element.getAttribute('height'))) {
      addFinding(
        element,
        'missing-dimensions',
        'info',
        'The image has no width and height attributes.',
        'Add both attributes, or confirm that CSS reserves the image space.',
      )
    }
  }

  const highPriorityCount = images.filter((image) => image.highPriority).length
  if (highPriorityCount > 2) {
    addFinding(
      null,
      'too-many-high-priority',
      'warning',
      `${highPriorityCount} Keenpix images use fetchpriority="high".`,
      'Reserve high priority for the one or two most important visible images.',
    )
  }
  auditPreloads(document, images, hosts, addFinding)

  if (lcpSelector) {
    const target = document.querySelector(lcpSelector)
    const image = images.find(({ element }) => element === target)
    if (image) {
      if (image.lazy) {
        addFinding(
          target,
          'lcp-lazy',
          'warning',
          'The selected main image uses loading="lazy".',
          'Load the main visible image eagerly.',
        )
      }
      if (!image.highPriority) {
        addFinding(
          target,
          'lcp-priority-missing',
          'warning',
          'The selected main image does not use fetchpriority="high".',
          'Add fetchpriority="high" to the main visible image.',
        )
      }
    } else {
      addFinding(
        null,
        'lcp-not-found',
        'warning',
        'The --lcp selector does not match a Keenpix image.',
        'Select the img element that is the main visible image.',
      )
    }
  }
  if (!images.length) {
    addFinding(
      null,
      'no-keenpix-images',
      'warning',
      'No Keenpix images were found.',
      'Check that the HTML is fully rendered. Use --host for a custom domain that omits the project ID.',
    )
  }
  if (prewarm && images.length && !prewarmMatches) {
    addFinding(
      null,
      'prewarm-no-match',
      'warning',
      'No image on this page was compared with the prewarm settings.',
      'Check the prewarm sources and project ID.',
    )
  }
  const unusedWidths = prewarm
    ? prewarm.widths.filter((width) => !usedWidths.has(width))
    : []
  if (prewarmMatches && unusedWidths.length) {
    addFinding(
      null,
      'prewarm-width-unused',
      'info',
      `This page does not request these prewarmed widths: ${unusedWidths.join(', ')}.`,
      'Remove them if no other page uses them.',
    )
  }
  dom.window.close()

  return {
    version: 1,
    summary: {
      images: imageElements.length,
      info: findings.filter(({ severity }) => severity === 'info').length,
      keenpixImages: images.length,
      warnings: findings.filter(({ severity }) => severity === 'warning')
        .length,
    },
    findings,
  }
}
