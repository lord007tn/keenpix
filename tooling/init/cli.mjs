import { parseArgs } from 'node:util'
import { applyPlan, undoChanges } from './changes.mjs'
import { InitError } from './errors.mjs'
import { createPlan } from './plan.mjs'
import { resolveRoot } from './safe-fs.mjs'
import { validateAllowedHosts, validateProjectId } from './validate.mjs'

const usage = `Usage: node tooling/init/cli.mjs [preview|apply|undo] [options]

Commands:
  preview   Report usage, risks and planned files without writing (default)
  apply     Create the planned files
  undo      Delete the files created by apply, if they are unedited and unused

Options:
  --cwd <directory>         App directory (default: current directory)
  --project-id <id>         Public project ID from Settings > General
  --allow-host <hostname>   Source hostname to deliver through Keenpix (repeatable)
  --framework <name>        next or nuxt, when both are installed
  --nuxt-image-major <n>    1 or 2, when the declared version is not a plain range
  --format <type>           human (default) or json
  --help                    Show this help

Exit codes: 0 success, 1 conflict or missing input for apply, 2 invalid usage or failure
`

function readChoice(value, choices, label) {
  if (value !== undefined && !choices.includes(value)) {
    throw new InitError(
      'invalid-arguments',
      `${label} must be one of: ${choices.join(', ')}.`,
    )
  }
  return value
}

function readArguments() {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        'allow-host': { default: [], multiple: true, type: 'string' },
        cwd: { default: '.', type: 'string' },
        format: { default: 'human', type: 'string' },
        framework: { type: 'string' },
        help: { type: 'boolean' },
        'nuxt-image-major': { type: 'string' },
        'project-id': { type: 'string' },
      },
    })
  } catch {
    throw new InitError(
      'invalid-arguments',
      'Invalid arguments. Run with --help for usage.',
    )
  }
}

function formatHuman(report) {
  const lines = [`Keenpix init ${report.command}: ${report.status}`]
  const addList = (title, items) => {
    if (items?.length) {
      lines.push('', title, ...items.map((item) => `  - ${item}`))
    }
  }
  if (report.framework) {
    const { elements, scannedFiles, sources } = report.usage
    lines.push(
      `Framework: ${report.framework.name} ${report.framework.major ?? '(unknown version)'}`,
      `Config: ${report.configuration.file ?? 'none found'}`,
      `Sources in ${scannedFiles} files: ${sources.remote} remote, ${sources.local} local, ${sources.dynamic} dynamic`,
    )
    addList(
      'Likely image elements',
      Object.entries(elements).map(([name, count]) => `${name}: ${count}`),
    )
    addList(
      'Image hostnames',
      report.origins.map(
        ({ hostname, inConfig, references }) =>
          `${hostname} (${references} references${inConfig ? ', in config' : ''})`,
      ),
    )
  }
  addList(
    'Risks',
    report.risks?.map(({ code, message }) => `${code}: ${message}`),
  )
  addList(
    'Conflicts',
    report.conflicts?.map(({ code, message }) => `${code}: ${message}`),
  )
  addList('Pass these options to continue', report.missingInput)
  addList('Removed', report.removed)
  for (const { content, path } of report.files ?? []) {
    const label = report.status === 'ready' ? 'Will create' : 'Generated file'
    lines.push('', `${label}: ${path}`)
    if (report.command === 'preview') {
      lines.push('', content.trimEnd())
    }
  }
  for (const [index, { code, title }] of (
    report.instructions ?? []
  ).entries()) {
    lines.push('', `${index + 1}. ${title}`)
    if (code) {
      lines.push('', code.replace(/^(?=.)/gm, '   '))
    }
  }
  if (report.status === 'ready') {
    lines.push('', 'Nothing was written. Run apply with the same options.')
  }
  return `${lines.join('\n')}\n`
}

function run(values, positionals) {
  if (positionals.length > 1) {
    throw new InitError('invalid-arguments', 'Pass one command at most.')
  }
  const command = readChoice(
    positionals[0] ?? 'preview',
    ['preview', 'apply', 'undo'],
    'The command',
  )
  readChoice(values.format, ['human', 'json'], '--format')
  readChoice(values.framework, ['next', 'nuxt'], '--framework')
  readChoice(values['nuxt-image-major'], ['1', '2'], '--nuxt-image-major')
  const root = resolveRoot(values.cwd)
  if (command === 'undo') {
    return { schemaVersion: 1, command, ...undoChanges(root) }
  }

  const plan = createPlan(root, {
    allowedHosts: validateAllowedHosts(values['allow-host']),
    framework: values.framework,
    nuxtImageMajor: values['nuxt-image-major']
      ? Number(values['nuxt-image-major'])
      : undefined,
    projectId:
      values['project-id'] === undefined
        ? undefined
        : validateProjectId(values['project-id']),
  })
  if (command === 'apply' && plan.status === 'ready') {
    applyPlan(root, plan)
    plan.status = 'applied'
  }
  return { schemaVersion: 1, command, ...plan }
}

// Read early so that argument errors are machine-readable too.
const json = /--format[= ]json\b/.test(process.argv.join(' '))
try {
  const { positionals, values } = readArguments()
  if (values.help) {
    process.stdout.write(usage)
  } else {
    const report = run(values, positionals)
    process.stdout.write(
      json ? `${JSON.stringify(report, null, 2)}\n` : formatHuman(report),
    )
    if (
      report.status === 'conflict' ||
      (report.command === 'apply' && report.status === 'needs-input')
    ) {
      process.exitCode = 1
    }
  }
} catch (error) {
  const { code, message } =
    error instanceof InitError
      ? error
      : { code: 'unexpected', message: 'Init failed unexpectedly.' }
  if (json) {
    process.stdout.write(
      `${JSON.stringify({ schemaVersion: 1, status: 'error', error: { code, message } }, null, 2)}\n`,
    )
  } else {
    process.stderr.write(`${message}\n`)
  }
  process.exitCode = 2
}
