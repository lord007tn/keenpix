import { randomUUID } from 'node:crypto'
import {
  existsSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { basename, isAbsolute, relative, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'
import { auditHtml } from './audit.mjs'
import {
  compareBaseline,
  emptyBaseline,
  pagePattern,
  readBaseline,
  updateBaseline,
} from './baseline.mjs'

const usage = `Usage: node tooling/image-audit/cli.mjs <rendered.html> [options]

Options:
  --prewarm <file>   Prewarm request JSON
  --project <file>   Project settings JSON
  --host <hostname>  Custom image domain without a project ID in its URLs (repeatable)
  --lcp <selector>   CSS selector for the main visible img
  --format <type>    human (default) or json
  --strict           Exit 1 when there are warnings
  --baseline <file>  Compare findings with an accepted baseline
  --fail-on-new      Exit 1 when a warning is not in the baseline
  --write-baseline <file>
                     Accept this page's current findings into a baseline file
  --page <id>        Stable page name in the baseline (default: the HTML path)
  --help             Show this help

Exit codes: 0 passed, 1 check failed, 2 invalid input.
`

const prewarmFormats = ['auto', 'avif', 'webp', 'jpeg', 'png']
const prewarmFits = ['cover', 'contain', 'fill', 'inside']
const projectFits = [...prewarmFits, 'outside']
const maxProjectWidth = 10_000
const urlPattern = /^https?:/i

// Messages from this class are fixed text. Other errors can quote file content.
class InputError extends Error {}

function readInput(path, label) {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    throw new InputError(`Cannot read the ${label} file.`)
  }
}

function readJsonObject(path, label) {
  let value
  try {
    value = JSON.parse(readInput(path, label))
  } catch (error) {
    if (error instanceof InputError) {
      throw error
    }
    throw new InputError(`The ${label} file is not valid JSON.`)
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new InputError(`The ${label} file must contain a JSON object.`)
  }
  return value
}

function readInteger(value, min, max, label) {
  if (value === undefined) {
    return
  }
  const number =
    typeof value === 'string' && value.trim() ? Number(value) : value
  if (!Number.isInteger(number) || number < min || number > max) {
    throw new InputError(
      `${label} must be a whole number from ${min} to ${max}.`,
    )
  }
  return number
}

function readChoice(value, choices, label) {
  if (value !== undefined && !choices.includes(value)) {
    throw new InputError(`${label} must be one of: ${choices.join(', ')}.`)
  }
  return value
}

function readPrewarm(path) {
  const input = readJsonObject(path, 'prewarm')
  const widths = input.widths ?? [320, 640, 768, 960, 1280]
  const formats = input.formats ?? ['avif', 'webp']
  if (!(Array.isArray(widths) && widths.length && widths.length <= 10)) {
    throw new InputError('Prewarm widths must be a list of 1 to 10 numbers.')
  }
  if (!(Array.isArray(formats) && formats.length && formats.length <= 5)) {
    throw new InputError('Prewarm formats must be a list of 1 to 5 formats.')
  }
  if (
    input.sources !== undefined &&
    !(
      Array.isArray(input.sources) &&
      input.sources.length &&
      input.sources.every((source) => typeof source === 'string')
    )
  ) {
    throw new InputError('Prewarm sources must be a non-empty list of URLs.')
  }
  if (input.src !== undefined && typeof input.src !== 'string') {
    throw new InputError('Prewarm src must be a URL.')
  }
  const sources = [...(input.sources ?? []), ...(input.src ? [input.src] : [])]
  return {
    dpr: readInteger(input.dpr, 1, 3, 'Prewarm dpr'),
    fit: readChoice(input.fit, prewarmFits, 'Prewarm fit'),
    formats: formats.map((format) =>
      // null is not undefined, so an empty entry cannot pass as omitted.
      readChoice(format ?? null, prewarmFormats, 'Each prewarm format'),
    ),
    quality: readInteger(input.quality, 30, 100, 'Prewarm quality'),
    sources: sources.length ? sources : undefined,
    widths: widths.map((width) =>
      readInteger(width ?? null, 1, 5000, 'Each prewarm width'),
    ),
  }
}

function readProject(path) {
  const input = readJsonObject(path, 'project')
  const project = input.project ?? input
  if (!project || typeof project !== 'object') {
    throw new InputError('The project file must contain a project object.')
  }
  if (project.id !== undefined && typeof project.id !== 'string') {
    throw new InputError('Project id must be a string.')
  }
  if (
    project.autoFormat !== undefined &&
    typeof project.autoFormat !== 'boolean'
  ) {
    throw new InputError('Project autoFormat must be true or false.')
  }
  return {
    autoFormat: project.autoFormat,
    defaultDpr: readInteger(project.defaultDpr, 1, 3, 'Project defaultDpr'),
    defaultFit: readChoice(
      project.defaultFit,
      projectFits,
      'Project defaultFit',
    ),
    defaultQuality: readInteger(
      project.defaultQuality,
      30,
      100,
      'Project defaultQuality',
    ),
    id: project.id,
    maxWidth: readInteger(
      project.maxWidth ?? undefined,
      0,
      maxProjectWidth,
      'Project maxWidth',
    ),
  }
}

function readPage(value, htmlPath) {
  let page = value
  if (page === undefined) {
    // CI checkouts differ in absolute path, so use the path from the cwd.
    page = relative(process.cwd(), resolve(htmlPath)).split(sep).join('/')
    if (!page || page.startsWith('..') || isAbsolute(page)) {
      page = basename(htmlPath)
    }
  }
  if (!pagePattern.test(page)) {
    throw new InputError(
      'The page name must be 1 to 200 letters, digits, spaces, or . _ - / characters. Set one with --page.',
    )
  }
  return page
}

function loadBaseline(path, allowMissing) {
  if (allowMissing && !existsSync(path)) {
    return emptyBaseline()
  }
  const baseline = readBaseline(readJsonObject(path, 'baseline'))
  if (!baseline) {
    throw new InputError(
      'The baseline file is not a valid image audit baseline.',
    )
  }
  return baseline
}

function saveBaseline(path, baseline) {
  const temporary = `${path}.${randomUUID()}.tmp`
  try {
    writeFileSync(temporary, `${JSON.stringify(baseline, null, 2)}\n`, {
      flag: 'wx',
    })
    renameSync(temporary, path)
  } catch {
    throw new InputError('Cannot write the baseline file.')
  } finally {
    rmSync(temporary, { force: true })
  }
}

function formatHuman(report, statuses, comparison) {
  const { images, info, keenpixImages, warnings } = report.summary
  const lines = report.findings.map(
    ({ code, fix, image, line, message, severity }, index) => {
      const location = [image && `image ${image}`, line && `line ${line}`]
        .filter(Boolean)
        .join(', ')
      const status = statuses ? ` [${statuses[index]}]` : ''
      return `${severity.toUpperCase()} ${code}${location ? ` (${location})` : ''}${status}\n  ${message}\n  Fix: ${fix}\n`
    },
  )
  if (comparison) {
    for (const { code, count, severity } of comparison.fixedIssues) {
      lines.push(
        `FIXED ${severity.toUpperCase()} ${code}${count > 1 ? ` (${count} times)` : ''}\n`,
      )
    }
  }
  lines.push(
    `Checked ${keenpixImages} Keenpix images out of ${images} images: ${warnings} warnings, ${info} info.`,
  )
  if (comparison) {
    lines.push(
      `Baseline page ${comparison.page}${comparison.pageInBaseline ? '' : ' (not in baseline)'}: ${comparison.new} new (${comparison.newWarnings} warnings), ${comparison.recurring} recurring, ${comparison.fixed} fixed.`,
    )
  }
  return `${lines.join('\n')}\n`
}

function readArguments() {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        baseline: { type: 'string' },
        'fail-on-new': { type: 'boolean' },
        format: { default: 'human', type: 'string' },
        help: { type: 'boolean' },
        host: { default: [], multiple: true, type: 'string' },
        lcp: { type: 'string' },
        page: { type: 'string' },
        prewarm: { type: 'string' },
        project: { type: 'string' },
        strict: { type: 'boolean' },
        'write-baseline': { type: 'string' },
      },
    })
  } catch {
    throw new InputError('Invalid arguments. Run with --help for usage.')
  }
}

function run() {
  const { positionals, values } = readArguments()
  if (values.help) {
    process.stdout.write(usage)
    return
  }
  if (positionals.length !== 1) {
    throw new InputError('Pass exactly one rendered HTML file.')
  }
  if (urlPattern.test(positionals[0])) {
    throw new InputError('URLs are not fetched. Pass a saved HTML file.')
  }
  readChoice(values.format, ['human', 'json'], '--format')
  if (values['fail-on-new'] && !values.baseline) {
    throw new InputError('--fail-on-new needs --baseline.')
  }
  const tracksBaseline = values.baseline || values['write-baseline']
  const page = tracksBaseline
    ? readPage(values.page, positionals[0])
    : undefined
  // Read both baselines first, so invalid input never leaves a partial write.
  const baseline = values.baseline && loadBaseline(values.baseline, false)
  const target =
    values['write-baseline'] && loadBaseline(values['write-baseline'], true)

  const options = {
    hosts: values.host.map((host) => host.toLowerCase()),
    lcpSelector: values.lcp,
    prewarm: values.prewarm ? readPrewarm(values.prewarm) : undefined,
    project: values.project ? readProject(values.project) : undefined,
  }
  const html = readInput(positionals[0], 'HTML')
  let report
  try {
    report = auditHtml(html, options)
  } catch (error) {
    if (error?.name === 'SyntaxError' && values.lcp) {
      throw new InputError('--lcp is not a valid CSS selector.')
    }
    throw error
  }

  const { comparison, statuses } = baseline
    ? compareBaseline(baseline, page, report.findings)
    : {}
  if (target) {
    saveBaseline(
      values['write-baseline'],
      updateBaseline(target, page, report.findings),
    )
  }

  if (values.format === 'json') {
    const output = comparison
      ? {
          version: report.version,
          summary: report.summary,
          baseline: comparison,
          findings: report.findings.map((finding, index) => ({
            ...finding,
            status: statuses[index],
          })),
        }
      : report
    process.stdout.write(`${JSON.stringify(output, null, 2)}\n`)
  } else {
    process.stdout.write(formatHuman(report, statuses, comparison))
  }
  if (
    (values.strict && report.summary.warnings) ||
    (values['fail-on-new'] && comparison.newWarnings)
  ) {
    process.exitCode = 1
  }
}

try {
  run()
} catch (error) {
  process.stderr.write(
    `${error instanceof InputError ? error.message : 'The audit failed while processing the HTML.'}\n`,
  )
  process.exitCode = 2
}
