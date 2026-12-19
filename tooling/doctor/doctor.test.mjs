import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { checkCompose, checkEnvironment } from './config-checks.mjs'
import { runDoctor } from './doctor.mjs'
import { parseEnvFile } from './env-file.mjs'
import { describeProbe, parseProbeOrigin, readWorkerStall } from './probes.mjs'
import { assessQueueProgress } from './queue-progress.mjs'

const cliPath = fileURLToPath(new URL('./cli.mjs', import.meta.url))
// Builds a Compose-style ${NAME} reference without a template literal.
const reference = (name) => ['$', '{', name, '}'].join('')
const noop = () => undefined
const transformCachePattern = /Transform is not ready: cache probe failed/
const redirectPattern = /redirect \(HTTP 302\)/
const timeoutPattern = /did not answer in time/
const loopbackPattern = /loopback IP/
const unreadableEnvPattern = /Cannot read the env file/
const observeNeedsAppPattern = /--observe needs --app-url/

// Synthetic values only. Distinct strings let the tests prove none is printed.
const authSecret = 'a1'.repeat(32)
const workerSecret = 'b2'.repeat(32)
const goodEnv = `
POSTGRES_PASSWORD="pg-Synthetic-Password-0001"
BETTER_AUTH_SECRET=${authSecret}
KEENPIX_WORKER_SECRET='${workerSecret}'
KEENPIX_SUPER_ADMIN_EMAIL=admin@corp.internal
KEENPIX_SUPER_ADMIN_PASSWORD=admin-Synthetic-Password-0002 # trailing comment
KEENPIX_APP_URL=https://img.corp.internal
BETTER_AUTH_URL=https://img.corp.internal
EMAIL_PROVIDER=smtp
SMTP_HOST=smtp.corp.internal
SMTP_FROM_EMAIL=keenpix@corp.internal
KEENPIX_CACHE_S3_SECRET_ACCESS_KEY=maxio-Synthetic-Secret-0003
KEENPIX_APP_IMAGE=ghcr.io/lord007tn/keenpix-app:v0.4.0
KEENPIX_TRANSFORM_IMAGE=ghcr.io/lord007tn/keenpix-transform:v0.4.0
KEENPIX_WORKER_IMAGE=ghcr.io/lord007tn/keenpix-worker:v0.4.0
KEENPIX_DOCS_IMAGE=ghcr.io/lord007tn/keenpix-docs:v0.4.0
`
const secretValues = [
  authSecret,
  workerSecret,
  'pg-Synthetic-Password-0001',
  'admin-Synthetic-Password-0002',
  'maxio-Synthetic-Secret-0003',
]

const composeFixture = `services:
  dragonfly:
    command:
      - --dir=/data
      - --dbfilename=dump
  app:
    image: app
  transform:
    image: transform
  worker:
    image: worker
`

function check(text) {
  return checkEnvironment(parseEnvFile(text))
}

function ids(findings, level) {
  return findings
    .filter((finding) => !level || finding.level === level)
    .map((finding) => finding.id)
}

async function withFixture(files, run) {
  const directory = mkdtempSync(join(tmpdir(), 'keenpix-doctor-'))
  try {
    for (const [name, text] of Object.entries(files)) {
      writeFileSync(join(directory, name), text)
    }
    return await run(directory)
  } finally {
    rmSync(directory, { force: true, recursive: true })
  }
}

async function withServer(handler, run) {
  const hits = []
  const server = createServer((req, res) => {
    hits.push(req.url)
    handler(req, res)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    return await run(`http://127.0.0.1:${server.address().port}`, hits)
  } finally {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  }
}

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

test('parses Compose-style env files without resolving references', () => {
  const env = parseEnvFile(
    `export A="x # kept"\nB=y # dropped\nB=z\nC=${reference('A')}\nD='${reference('A')}'\nnot a line\nE="open\n`,
  )
  assert.equal(env.values.get('A'), 'x # kept')
  assert.equal(env.values.get('B'), 'z')
  assert.deepEqual(env.duplicates, ['B'])
  assert.deepEqual([...env.interpolated], ['C'])
  assert.deepEqual(env.invalidLines, [6, 7])
})

test('quoted escapes and literal dollars do not hide interpolation', () => {
  const env = parseEnvFile(String.raw`A="ab\"cd\\ef\n"
B='x\'y$VAULT'
C=$VAULT
D="prefix-$VAULT"
E=$$VAULT
F="\$VAULT"
G=$$one-$TWO
H="bad"tail
I="\a\b\f\v\0"`)
  assert.equal(env.values.get('A'), 'ab"cd\\ef\n')
  assert.equal(env.values.get('B'), "x'y$VAULT")
  assert.equal(env.values.get('E'), '$VAULT')
  assert.equal(env.values.get('F'), '$VAULT')
  assert.equal(env.values.get('I'), '\u0007\b\f\v\\')
  assert.deepEqual([...env.interpolated], ['C', 'D', 'G'])
  assert.deepEqual(env.invalidLines, [8])
  const findings = check('KEENPIX_WORKER_SECRET=$FROM_VAULT')
  assert.ok(ids(findings).includes('env.interpolated'))
  assert.ok(!ids(findings).includes('env.worker-secret-short'))
})

test('inherited provider names are unsupported and mixed tags stay private', async () => {
  for (const name of ['constructor', '__proto__', 'toString']) {
    assert.ok(
      ids(check(`EMAIL_PROVIDER=${name}`), 'error').includes(
        'env.email-provider',
      ),
    )
  }
  await withFixture(
    {
      '.env': goodEnv.replace(
        'keenpix-worker:v0.4.0',
        'keenpix-worker:private-build',
      ),
    },
    async (dir) => {
      for (const format of ['human', 'json']) {
        const { output } = await runDoctor([
          '--env',
          join(dir, '.env'),
          '--format',
          format,
        ])
        assert.ok(output.includes('KEENPIX_WORKER_IMAGE'))
        assert.ok(!output.includes('private-build'))
      }
    },
  )
})

test('shell overrides apply to Compose inputs but leave env_file switches and email intact', async () => {
  await withFixture(
    { '.env': `${goodEnv}KEENPIX_RUN_MIGRATIONS=off\n` },
    async (dir) => {
      const result = await runDoctor(
        ['--env', join(dir, '.env'), '--shell-env', '--format', 'json'],
        {
          shellEnvironment: {
            KEENPIX_RUN_MIGRATIONS: 'false',
            EMAIL_PROVIDER: 'invalid',
            BETTER_AUTH_SECRET: 'short',
          },
        },
      )
      const findings = ids(JSON.parse(result.output).findings)
      assert.ok(findings.includes('env.entrypoint-switch'))
      assert.ok(!findings.includes('env.email-provider'))
      assert.ok(findings.includes('env.auth-secret-weak'))
    },
  )
})

test('a complete self-host env file has no errors or warnings', () => {
  const findings = check(goodEnv)
  assert.deepEqual(ids(findings, 'error'), [])
  assert.deepEqual(ids(findings, 'warn'), [])
  assert.ok(ids(findings, 'ok').includes('env.auth-secret'))
})

test('the shipped .env.example placeholders are reported', () => {
  const findings = check(`
POSTGRES_PASSWORD="change-me-for-a-real-deploy"
BETTER_AUTH_SECRET="REPLACE_ME-run-openssl-rand-hex-32"
KEENPIX_WORKER_SECRET="REPLACE_ME-run-openssl-rand-hex-32"
KEENPIX_SUPER_ADMIN_EMAIL="admin@example.com"
KEENPIX_SUPER_ADMIN_PASSWORD="change-me-before-running"
`)
  assert.deepEqual(ids(findings, 'error').sort(), [
    'env.auth-secret-weak',
    'env.weak-password',
    'env.worker-secret-placeholder',
  ])
  assert.ok(ids(findings, 'warn').includes('env.secret-reuse'))
  assert.ok(ids(findings, 'warn').includes('env.image-latest'))
})

test('missing Compose-required variables are errors, references are unknown', () => {
  const findings = check(
    `BETTER_AUTH_SECRET=${reference('FROM_VAULT')}\nKEENPIX_WORKER_SECRET=\n`,
  )
  const required = findings.filter((finding) => finding.id === 'env.required')
  assert.equal(required.length, 4)
  assert.ok(
    required.some((finding) =>
      finding.message.startsWith('KEENPIX_WORKER_SECRET is empty'),
    ),
  )
  assert.ok(
    !required.some((finding) => finding.message.includes('BETTER_AUTH_SECRET')),
  )
  assert.ok(ids(findings, 'unknown').includes('env.interpolated'))
})

test('entrypoint switches accept only the exact spellings the script checks', () => {
  assert.ok(
    ids(check(`${goodEnv}KEENPIX_RUN_MIGRATIONS=False`), 'error').includes(
      'env.entrypoint-switch',
    ),
  )
  assert.ok(
    ids(check(`${goodEnv}KEENPIX_RUN_SEED=off`), 'error').includes(
      'env.entrypoint-switch',
    ),
  )
  const disabled = check(`${goodEnv}KEENPIX_RUN_MIGRATIONS=false`)
  assert.deepEqual(ids(disabled, 'error'), [])
  assert.ok(ids(disabled, 'warn').includes('env.migrations-disabled'))
  assert.deepEqual(ids(check(`${goodEnv}KEENPIX_RUN_SEED=no`), 'error'), [])
})

test('accepts tagged prewarm queues and rejects invalid prefixes without echoing them', () => {
  assert.deepEqual(
    ids(check(`${goodEnv}KEENPIX_QUEUE_PREFIX={shop_1-dev}`), 'error'),
    [],
  )
  const findings = check(`${goodEnv}KEENPIX_QUEUE_PREFIX=customer-name`)
  assert.deepEqual(ids(findings, 'error'), ['env.queue-prefix'])
  assert.ok(!JSON.stringify(findings).includes('customer-name'))
})

test('startup settings that crash a service are errors', () => {
  const findings = check(`${goodEnv}
KEENPIX_MODE=cloud
EMAIL_PROVIDER=postmark
KEENPIX_WORKBENCH_USERNAME=operator
KEENPIX_WORKER_CONCURRENCY=0
KEENPIX_AVIF_EFFORT=4
KEENPIX_PORT=http
`)
  assert.deepEqual(ids(findings, 'error').sort(), [
    'env.avif-effort',
    'env.email-credentials',
    'env.incomplete-group',
    'env.mode-cloud',
    'env.port',
    'env.worker-concurrency',
  ])
})

test('external S3 without its own keys and mixed image tags warn', () => {
  const findings = check(
    `${goodEnv.replace('keenpix-docs:v0.4.0', 'keenpix-docs:v0.3.2')}KEENPIX_CACHE_S3_ENDPOINT=https://acct.r2.cloudflarestorage.com\n`,
  )
  assert.deepEqual(ids(findings, 'warn').sort(), [
    'env.image-mixed',
    'env.s3-partial',
  ])
})

test('compose checks find old layouts', () => {
  assert.deepEqual(ids(checkCompose(composeFixture)), ['compose.layout'])
  const old = checkCompose(
    'services:\n  dragonfly:\n    image: d\n  app:\n    image: a\n  transform:\n    image: t\n',
  )
  assert.deepEqual(ids(old).sort(), [
    'compose.dragonfly-snapshots',
    'compose.missing-service',
  ])
  assert.ok(
    ids(
      checkCompose(
        `${composeFixture}    environment:\n      KEENPIX_MODE: cloud\n`,
      ),
    ).includes('compose.cloud'),
  )
})

test('probe origins must be loopback IPs with no path or credentials', () => {
  assert.equal(parseProbeOrigin('http://127.0.0.1:3000', 'app').port, '3000')
  assert.equal(parseProbeOrigin('http://[::1]:3003/', 'docs').hostname, '::1')
  for (const raw of [
    'http://localhost:3000',
    'http://10.0.0.5:3000',
    'http://example.com',
    'https://127.0.0.1:3000',
    'http://127.0.0.1:3000/api/health',
    'http://127.0.0.1:3000/?x=1',
    'http://user:pass@127.0.0.1:3000',
    'file:///etc/passwd',
  ]) {
    assert.throws(() => parseProbeOrigin(raw, 'app'), raw)
  }
})

test('queue progress never calls a stall the worker does not confirm', () => {
  const at = (seconds, waiting, active = 0, failed = 0) => ({
    active,
    at: seconds * 1000,
    delayed: 0,
    failed,
    waiting,
  })
  const stuck = [at(0, 5), at(15, 5), at(30, 5)]
  const unavailable = readWorkerStall({
    status: 'unhealthy',
    components: {
      queue: { status: 'healthy' },
      worker: { status: 'unhealthy' },
    },
  })
  assert.deepEqual(ids(assessQueueProgress(stuck, unavailable)), [
    'queue.worker-unavailable',
  ])

  assert.deepEqual(ids(assessQueueProgress([at(0, 0), at(15, 0)], 'unknown')), [
    'queue.progress',
  ])
  assert.deepEqual(
    ids(assessQueueProgress([at(0, 9, 4), at(15, 3, 4)], 'unknown')),
    ['queue.progress'],
  )
  assert.deepEqual(ids(assessQueueProgress([at(0, 5)], 'unknown'), 'info'), [
    'queue.snapshot',
  ])
  // Paused or rate-limited: the worker's detector reports no stall.
  assert.deepEqual(ids(assessQueueProgress(stuck, 'clear'), 'info'), [
    'queue.not-moving',
  ])
  assert.deepEqual(ids(assessQueueProgress(stuck, 'unknown'), 'unknown'), [
    'queue.not-moving',
  ])
  assert.deepEqual(ids(assessQueueProgress(stuck, 'stalled'), 'error'), [
    'queue.stalled',
  ])
  assert.deepEqual(
    ids(assessQueueProgress([at(0, 5, 0, 1), at(15, 5, 0, 4)], 'unknown')),
    ['queue.failures', 'queue.progress'],
  )
  for (const samples of [[], [at(0, 0)], [at(0, 5), at(15, 0)]]) {
    assert.deepEqual(ids(assessQueueProgress(samples, 'stalled')), [
      'queue.stalled',
    ])
  }
})

test('failed HTTP statuses, including draining, never report healthy or unknown', async () => {
  const origin = parseProbeOrigin('http://127.0.0.1:3000', 'app')
  for (const service of ['app', 'worker', 'transform', 'docs']) {
    for (const body of [undefined, {}, { ok: true, status: 'healthy' }]) {
      assert.equal(
        describeProbe(service, origin, { status: 500, body })[0].level,
        'error',
      )
    }
    assert.equal(
      describeProbe(service, origin, { status: 200, body: {} })[0].level,
      'unknown',
    )
  }
  await withFixture({ '.env': goodEnv }, async (dir) => {
    for (const draining of [true, false]) {
      await withServer(
        (_req, res) => {
          if (draining) {
            json(res, 503, { ok: false, status: 'shutting_down' })
          } else {
            res.writeHead(500)
            res.end('sensitive upstream error')
          }
        },
        async (url) => {
          const result = await runDoctor([
            '--env',
            join(dir, '.env'),
            '--app-url',
            url,
          ])
          assert.equal(result.exitCode, 1)
          assert.ok(!result.output.includes('sensitive upstream error'))
        },
      )
    }
  })
})

test('probes report health, do not follow redirects, and never print secrets', async () => {
  let appCalls = 0
  await withServer(
    (req, res) => {
      if (req.url === '/api/health') {
        appCalls += 1
        json(res, 200, {
          checks: {
            prewarmQueue: {
              active: 0,
              delayed: 0,
              failed: 0,
              queued: 3,
              status: 'ready',
              waiting: 3,
            },
          },
          ok: true,
          status: 'ok',
        })
      } else if (req.url === '/health/ready') {
        json(res, 503, {
          components: { cache: false, database: true },
          status: 'unhealthy',
        })
      } else if (req.url === '/health/details') {
        json(res, 503, {
          components: {
            queue: {
              error:
                'Prewarm jobs are waiting with no active consumer for two minutes',
              status: 'unhealthy',
            },
            worker: { status: 'healthy' },
          },
          status: 'unhealthy',
        })
      } else {
        res.writeHead(302, { location: '/followed' })
        res.end()
      }
    },
    async (origin, hits) => {
      await withFixture(
        { '.env': goodEnv, 'compose.yml': composeFixture },
        async (directory) => {
          const waits = []
          const args = [
            '--env',
            join(directory, '.env'),
            '--compose',
            join(directory, 'compose.yml'),
            '--app-url',
            origin,
            '--transform-url',
            origin,
            '--worker-url',
            origin,
            '--docs-url',
            origin,
            '--observe',
            '3',
            '--interval',
            '5',
          ]
          const human = await runDoctor(args, { wait: (ms) => waits.push(ms) })
          const report = JSON.parse(
            (await runDoctor([...args, '--format', 'json'], { wait: noop }))
              .output,
          )

          assert.equal(human.exitCode, 1)
          assert.deepEqual(waits, [5000, 5000])
          assert.equal(appCalls, 6)
          assert.equal(report.inspected.queueSamples, 3)
          assert.ok(!hits.includes('/followed'))
          const levels = Object.fromEntries(
            report.findings.map((finding) => [finding.id, finding.level]),
          )
          assert.equal(levels['probe.app'], 'ok')
          assert.equal(levels['probe.transform'], 'error')
          assert.equal(levels['probe.worker'], 'error')
          assert.equal(levels['probe.docs'], 'error')
          assert.equal(levels['queue.stalled'], 'error')
          assert.match(human.output, transformCachePattern)
          assert.match(human.output, redirectPattern)
          for (const secret of secretValues) {
            assert.ok(!human.output.includes(secret))
            assert.ok(!JSON.stringify(report).includes(secret))
          }
        },
      )
    },
  )
})

test('a probe that never answers times out', async () => {
  await withServer(noop, async (origin) => {
    const started = Date.now()
    const { output } = await runDoctor([
      '--env',
      cliPath,
      '--compose',
      cliPath,
      '--app-url',
      origin,
      '--timeout',
      '500',
      '--format',
      'json',
    ])
    const report = JSON.parse(output)
    assert.ok(Date.now() - started < 3000)
    const probe = report.findings.find((finding) => finding.id === 'probe.app')
    assert.equal(probe.level, 'error')
    assert.match(probe.message, timeoutPattern)
  })
})

test('the CLI reports what it could not see and rejects unsafe arguments', async () => {
  await withFixture({}, (directory) => {
    const empty = spawnSync(process.execPath, [cliPath, '--format', 'json'], {
      cwd: directory,
      encoding: 'utf8',
    })
    assert.equal(empty.status, 0)
    const report = JSON.parse(empty.stdout)
    assert.deepEqual(
      report.findings.map((finding) => finding.id),
      ['env.not-found', 'probe.skipped'],
    )

    const remote = spawnSync(
      process.execPath,
      [cliPath, '--app-url', 'http://203.0.113.7:3000'],
      { cwd: directory, encoding: 'utf8' },
    )
    assert.equal(remote.status, 2)
    assert.match(remote.stderr, loopbackPattern)

    const missing = spawnSync(
      process.execPath,
      [cliPath, '--env', 'nope.env'],
      { cwd: directory, encoding: 'utf8' },
    )
    assert.equal(missing.status, 2)
    assert.match(missing.stderr, unreadableEnvPattern)

    const observe = spawnSync(process.execPath, [cliPath, '--observe', '3'], {
      cwd: directory,
      encoding: 'utf8',
    })
    assert.equal(observe.status, 2)
    assert.match(observe.stderr, observeNeedsAppPattern)
  })
})
