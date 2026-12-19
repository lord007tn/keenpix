import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { auditHtml } from './audit.mjs'

const usage = `Usage: node tooling/image-audit/cli.mjs <rendered.html> [options]

Options:
  --prewarm <file>   Prewarm request JSON
  --project <file>   Project settings JSON
  --host <hostname>  Custom image domain without a project ID in its URLs (repeatable)
  --lcp <selector>   CSS selector for the main visible img
  --format <type>    human (default) or json
  --strict           Exit 1 when there are warnings
  --help             Show this help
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

function readArguments() {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        format: { default: 'human', type: 'string' },
        help: { type: 'boolean' },
        host: { default: [], multiple: true, type: 'string' },
        lcp: { type: 'string' },
        prewarm: { type: 'string' },
        project: { type: 'string' },
        strict: { type: 'boolean' },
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

  if (values.format === 'json') {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
  } else {
    const { images, info, keenpixImages, warnings } = report.summary
    const lines = report.findings.map(
      ({ code, fix, image, line, message, severity }) => {
        const location = [image && `image ${image}`, line && `line ${line}`]
          .filter(Boolean)
          .join(', ')
        return `${severity.toUpperCase()} ${code}${location ? ` (${location})` : ''}\n  ${message}\n  Fix: ${fix}\n`
      },
    )
    lines.push(
      `Checked ${keenpixImages} Keenpix images out of ${images} images: ${warnings} warnings, ${info} info.`,
    )
    process.stdout.write(`${lines.join('\n')}\n`)
  }
  if (values.strict && report.summary.warnings) {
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
