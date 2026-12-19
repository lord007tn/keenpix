import { existsSync, readFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { checkCompose, checkEnvironment } from './config-checks.mjs'
import { parseEnvFile } from './env-file.mjs'
import {
  describeProbe,
  getJson,
  parseProbeOrigin,
  probeTargets,
  readQueueSample,
  readWorkerStall,
} from './probes.mjs'
import { assessQueueProgress } from './queue-progress.mjs'

export const usage = `Usage: node tooling/doctor/cli.mjs [options]

Read-only checks for a self-hosted Keenpix Docker Compose install. Without
probe URLs it reads local files only and makes no network requests.

Config:
  --env <file>            Env file to check (default: ./.env when present)
  --compose <file>        Compose file to check (default: ./docker-compose.yml when present)
  --shell-env             Also use variables exported in this shell; they
                          override the env file, as they do for Compose

Health probes (loopback IP origins only, e.g. http://127.0.0.1:3000):
  --app-url <origin>      GET /api/health
  --transform-url <origin>
                          GET /health/ready
  --worker-url <origin>   GET /health/details
  --docs-url <origin>     GET /health
  --timeout <ms>          Per-request timeout, 500-10000 (default 3000)

Queue progress (needs --app-url):
  --observe <count>       Sample the app's queue counts 2-10 times
  --interval <seconds>    Seconds between samples, 5-60 (default 15)

Output:
  --format <type>         human (default) or json
  --strict                Exit 1 on warnings as well as errors
  --help                  Show this help

Exit codes: 0 no errors, 1 errors found (or warnings with --strict),
2 invalid arguments or an unreadable file.
`

const levelOrder = ['error', 'warn', 'unknown', 'info', 'ok']

export class UsageError extends Error {}

function readBoundedInteger(raw, name, min, max, fallback) {
  if (raw === undefined) {
    return fallback
  }
  const value = Number(raw)
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new UsageError(
      `--${name} must be a whole number from ${min} to ${max}.`,
    )
  }
  return value
}

function readOptionalFile(explicit, fallback, label) {
  if (explicit !== undefined) {
    try {
      return { path: explicit, text: readFileSync(explicit, 'utf8') }
    } catch {
      throw new UsageError(`Cannot read the ${label} file.`)
    }
  }
  if (!existsSync(fallback)) {
    return
  }
  try {
    return { path: fallback, text: readFileSync(fallback, 'utf8') }
  } catch {
    throw new UsageError(`Cannot read the ${label} file.`)
  }
}

export async function runDoctor(
  argv,
  { shellEnvironment = process.env, wait = sleep } = {},
) {
  const { values: options } = parseArgs({
    args: argv,
    options: {
      'app-url': { type: 'string' },
      compose: { type: 'string' },
      'docs-url': { type: 'string' },
      env: { type: 'string' },
      format: { type: 'string' },
      help: { type: 'boolean' },
      interval: { type: 'string' },
      observe: { type: 'string' },
      'shell-env': { type: 'boolean' },
      strict: { type: 'boolean' },
      timeout: { type: 'string' },
      'transform-url': { type: 'string' },
      'worker-url': { type: 'string' },
    },
    strict: true,
  })
  if (options.help) {
    return { exitCode: 0, output: usage }
  }
  const format = options.format ?? 'human'
  if (format !== 'human' && format !== 'json') {
    throw new UsageError('--format must be human or json.')
  }
  const timeoutMs = readBoundedInteger(
    options.timeout,
    'timeout',
    500,
    10_000,
    3000,
  )
  const observe = readBoundedInteger(
    options.observe,
    'observe',
    2,
    10,
    undefined,
  )
  const intervalSeconds = readBoundedInteger(
    options.interval,
    'interval',
    5,
    60,
    15,
  )
  if (observe !== undefined && !options['app-url']) {
    throw new UsageError('--observe needs --app-url.')
  }
  if (options.interval !== undefined && observe === undefined) {
    throw new UsageError('--interval needs --observe.')
  }
  const origins = {}
  for (const service of Object.keys(probeTargets)) {
    const raw = options[`${service}-url`]
    if (raw !== undefined) {
      origins[service] = parseProbeOrigin(raw, service)
    }
  }

  const findings = []
  const envFile = readOptionalFile(options.env, '.env', 'env')
  const composeFile = readOptionalFile(
    options.compose,
    'docker-compose.yml',
    'compose',
  )

  if (envFile || options['shell-env']) {
    const env = envFile
      ? parseEnvFile(envFile.text)
      : {
          duplicates: [],
          interpolated: new Set(),
          invalidLines: [],
          values: new Map(),
        }
    if (options['shell-env']) {
      for (const [key, value] of Object.entries(shellEnvironment)) {
        if (value !== undefined) {
          env.values.set(key, value)
          env.interpolated.delete(key)
        }
      }
    }
    findings.push(...checkEnvironment(env))
  } else {
    findings.push({
      fix: 'Pass --env <file>, or --shell-env when the values are exported in this shell.',
      id: 'env.not-found',
      level: 'unknown',
      message:
        'No .env file found here, so environment settings were not checked. Values set in Coolify or another orchestrator are never visible to this tool.',
    })
  }
  if (composeFile) {
    findings.push(...checkCompose(composeFile.text))
  }

  // Probes: each service once, except the app when --observe asks for samples.
  const probeResults = {}
  const samples = []
  if (origins.app) {
    const rounds = observe ?? 1
    for (let round = 0; round < rounds; round += 1) {
      if (round > 0) {
        await wait(intervalSeconds * 1000)
      }
      const result = await getJson(
        origins.app,
        probeTargets.app.path,
        timeoutMs,
      )
      probeResults.app = result
      const sample = result.error
        ? undefined
        : readQueueSample(result.body, Date.now())
      if (sample) {
        samples.push(sample)
      }
    }
  }
  for (const service of ['transform', 'worker', 'docs']) {
    if (origins[service]) {
      probeResults[service] = await getJson(
        origins[service],
        probeTargets[service].path,
        timeoutMs,
      )
    }
  }
  for (const [service, result] of Object.entries(probeResults)) {
    findings.push(
      ...describeProbe(service, origins[service], result, timeoutMs),
    )
  }
  const workerStall = probeResults.worker
    ? readWorkerStall(probeResults.worker.body)
    : 'unknown'
  findings.push(...assessQueueProgress(samples, workerStall))
  if (Object.keys(origins).length === 0) {
    findings.push({
      id: 'probe.skipped',
      level: 'info',
      message: 'Running services were not checked; no probe URLs were given.',
      fix: 'Add --app-url http://127.0.0.1:3000 (and --docs-url http://127.0.0.1:3003) to check a local stack.',
    })
  }

  findings.sort(
    (a, b) => levelOrder.indexOf(a.level) - levelOrder.indexOf(b.level),
  )
  const summary = Object.fromEntries(
    levelOrder.map((level) => [
      level,
      findings.filter((finding) => finding.level === level).length,
    ]),
  )
  const exitCode =
    summary.error > 0 || (options.strict && summary.warn > 0) ? 1 : 0
  const inspected = {
    compose: composeFile?.path ?? null,
    env: envFile?.path ?? null,
    probes: Object.fromEntries(
      Object.entries(origins).map(([service, origin]) => [
        service,
        `${origin.origin}${probeTargets[service].path}`,
      ]),
    ),
    queueSamples: samples.length,
    shellEnv: Boolean(options['shell-env']),
  }

  if (format === 'json') {
    return {
      exitCode,
      output: `${JSON.stringify({ findings, inspected, summary, version: 1 }, null, 2)}\n`,
    }
  }
  const lines = [
    'Keenpix doctor (read-only)',
    `Env: ${inspected.env ?? (inspected.shellEnv ? 'shell only' : 'not found')}  Compose: ${inspected.compose ?? 'not found'}  Probes: ${Object.keys(origins).join(', ') || 'none'}`,
    '',
  ]
  for (const finding of findings) {
    lines.push(`${finding.level.toUpperCase().padEnd(8)}${finding.message}`)
    if (finding.fix && finding.level !== 'ok') {
      lines.push(`        → ${finding.fix}`)
    }
  }
  lines.push(
    '',
    `${summary.error} errors, ${summary.warn} warnings, ${summary.unknown} unknown, ${summary.info} info, ${summary.ok} ok`,
  )
  return { exitCode, output: `${lines.join('\n')}\n` }
}
