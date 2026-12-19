// Offline checks against the self-host contract in the root docker-compose.yml,
// docker-entrypoint.sh, and the app, transform, and worker env schemas.
// Findings name variables but never include their values.

const generateHint = 'Generate one with `openssl rand -hex 32`.'
const emailPattern = /^[^\s@]+@[^\s@]+$/
const bundledMaxioPattern = /^https?:\/\/maxio(:\d+)?\/?$/
const portPattern = /^\d+$/
const positiveIntegerPattern = /^[1-9]\d*$/
const queuePrefixPattern = /^\{[A-Za-z0-9_-]{1,80}\}$/
const serviceLinePattern = /^ {2}([A-Za-z0-9_.-]+):\s*$/gm
const cloudModePattern = /KEENPIX_MODE:\s*cloud/

// docker-compose.yml refuses to start (`${VAR:?}`) when these are unset or empty.
const composeRequired = [
  'POSTGRES_PASSWORD',
  'BETTER_AUTH_SECRET',
  'KEENPIX_WORKER_SECRET',
  'KEENPIX_SUPER_ADMIN_EMAIL',
  'KEENPIX_SUPER_ADMIN_PASSWORD',
]

// Same rule as isWeakSecret in apps/app/src/lib/auth/server.ts. The app throws
// at boot in production when BETTER_AUTH_SECRET matches it.
const placeholderMarkers = [
  'change-me',
  'dev-secret',
  'placeholder',
  'example',
  'replace',
  'generate',
  'openssl',
  'rand -hex',
]

function hasPlaceholder(value) {
  const normalized = value.trim().toLowerCase()
  return placeholderMarkers.some((marker) => normalized.includes(marker))
}

// docker-entrypoint.sh treats exactly these three spellings as "off". Anything
// else, including `False`, `off`, or `0 `, leaves the step enabled.
const entrypointOff = new Set(['false', '0', 'no'])
const entrypointLooksOff = new Set(['off', 'n', 'disabled', 'disable', 'none'])

const imageVariables = [
  'KEENPIX_APP_IMAGE',
  'KEENPIX_TRANSFORM_IMAGE',
  'KEENPIX_WORKER_IMAGE',
  'KEENPIX_DOCS_IMAGE',
]

// Checked inputs interpolated by the bundled Compose file. Values passed
// only through env_file (notably migrations, seed and email) stay file-local.
const composeInputs = [
  ...composeRequired,
  ...imageVariables,
  'BETTER_AUTH_URL',
  'KEENPIX_AVIF_EFFORT',
  'KEENPIX_CACHE_S3_ACCESS_KEY_ID',
  'KEENPIX_CACHE_S3_BUCKET',
  'KEENPIX_CACHE_S3_ENDPOINT',
  'KEENPIX_CACHE_S3_SECRET_ACCESS_KEY',
  'KEENPIX_DOCS_PORT',
  'KEENPIX_PORT',
  'KEENPIX_QUEUE_PREFIX',
  'KEENPIX_WORKBENCH_PASSWORD',
  'KEENPIX_WORKBENCH_USERNAME',
  'KEENPIX_WORKER_CONCURRENCY',
]

export function checkEnvironment(env, shell) {
  const findings = []
  const add = (level, id, message, fix) =>
    findings.push(fix ? { fix, id, level, message } : { id, level, message })
  const read = (key) => {
    if (shell && composeInputs.includes(key) && shell[key] !== undefined) {
      return shell[key] === ''
        ? { state: 'empty' }
        : { state: 'set', value: shell[key] }
    }
    if (!env.values.has(key)) {
      return { state: 'missing' }
    }
    const value = env.values.get(key)
    if (env.interpolated.has(key)) {
      return { state: 'interpolated', value }
    }
    return value === '' ? { state: 'empty' } : { state: 'set', value }
  }
  const isSet = (key) =>
    read(key).state !== 'missing' && read(key).state !== 'empty'

  if (env.invalidLines.length > 0) {
    add(
      'warn',
      'env.invalid-lines',
      `Lines ${env.invalidLines.join(', ')} are not KEY=value assignments and are ignored by this check.`,
      'Compose may reject or misread them; fix or remove those lines.',
    )
  }
  for (const key of env.duplicates) {
    add(
      'warn',
      'env.duplicate',
      `${key} is assigned more than once; the last assignment wins.`,
      `Keep a single ${key} line.`,
    )
  }
  const unresolved = [...env.interpolated].filter(
    (key) => read(key).state === 'interpolated',
  )
  if (unresolved.length > 0) {
    add(
      'unknown',
      'env.interpolated',
      `The resolved values of ${unresolved.sort().join(', ')} were not checked because they reference other variables.`,
    )
  }

  for (const key of composeRequired) {
    const { state } = read(key)
    if (state === 'missing' || state === 'empty') {
      add(
        'error',
        'env.required',
        `${key} is ${state}. docker compose refuses to start without it.`,
        key.endsWith('SECRET') ? `Set ${key}. ${generateHint}` : `Set ${key}.`,
      )
    }
  }

  const authSecret = read('BETTER_AUTH_SECRET')
  if (authSecret.state === 'set') {
    if (
      authSecret.value.trim().length < 32 ||
      hasPlaceholder(authSecret.value)
    ) {
      add(
        'error',
        'env.auth-secret-weak',
        'BETTER_AUTH_SECRET is shorter than 32 characters or still a placeholder. The app refuses to start in production.',
        `Replace it. ${generateHint}`,
      )
    } else {
      add(
        'ok',
        'env.auth-secret',
        'BETTER_AUTH_SECRET looks like a generated secret.',
      )
    }
  }

  const workerSecret = read('KEENPIX_WORKER_SECRET')
  if (workerSecret.state === 'set') {
    if (workerSecret.value.length < 32) {
      add(
        'error',
        'env.worker-secret-short',
        'KEENPIX_WORKER_SECRET is shorter than 32 characters. Transform and worker refuse to start.',
        `Replace it. ${generateHint}`,
      )
    } else if (hasPlaceholder(workerSecret.value)) {
      add(
        'error',
        'env.worker-secret-placeholder',
        'KEENPIX_WORKER_SECRET is still the published placeholder, so anyone can call the transform prewarm endpoint.',
        `Replace it. ${generateHint}`,
      )
    } else {
      add(
        'ok',
        'env.worker-secret',
        'KEENPIX_WORKER_SECRET looks like a generated secret.',
      )
    }
  }
  if (
    authSecret.state === 'set' &&
    workerSecret.state === 'set' &&
    authSecret.value === workerSecret.value
  ) {
    add(
      'warn',
      'env.secret-reuse',
      'BETTER_AUTH_SECRET and KEENPIX_WORKER_SECRET are the same value.',
      'Use two different generated secrets.',
    )
  }

  for (const key of ['POSTGRES_PASSWORD', 'KEENPIX_SUPER_ADMIN_PASSWORD']) {
    const { state, value } = read(key)
    if (state === 'set' && (hasPlaceholder(value) || value.length < 12)) {
      // The seeded super admin is reachable from the public app.
      add(
        key === 'KEENPIX_SUPER_ADMIN_PASSWORD' && hasPlaceholder(value)
          ? 'error'
          : 'warn',
        'env.weak-password',
        `${key} is shorter than 12 characters or still a placeholder.`,
        key === 'POSTGRES_PASSWORD'
          ? 'Postgres applies this only when its volume is first created. On an existing volume, change the password inside Postgres first, then here.'
          : 'Set a long random value before the first start. The seed uses it only to create the admin; on a running install, also change the password in the app.',
      )
    }
  }
  const adminEmail = read('KEENPIX_SUPER_ADMIN_EMAIL')
  if (adminEmail.state === 'set' && !emailPattern.test(adminEmail.value)) {
    add(
      'error',
      'env.admin-email',
      'KEENPIX_SUPER_ADMIN_EMAIL is not an email address.',
      'Set the address you will sign in with.',
    )
  }

  // Startup steps run by docker-entrypoint.sh on every app start.
  for (const [key, step] of [
    ['KEENPIX_RUN_MIGRATIONS', 'migrations'],
    ['KEENPIX_RUN_SEED', 'seed'],
  ]) {
    const { state, value } = read(key)
    if (state !== 'set') {
      continue
    }
    const normalized = value.trim().toLowerCase()
    if (entrypointOff.has(value)) {
      if (step === 'migrations') {
        add(
          'warn',
          'env.migrations-disabled',
          'KEENPIX_RUN_MIGRATIONS is off, so upgrades do not migrate the database. A new image against an old schema fails at run time.',
          'After each upgrade, back up Postgres and run `docker compose run --rm app migrate` before starting the app.',
        )
      }
    } else if (
      entrypointOff.has(normalized) ||
      entrypointLooksOff.has(normalized)
    ) {
      add(
        'error',
        'env.entrypoint-switch',
        `${key} looks like it disables ${step}, but the entrypoint only accepts exactly "false", "0", or "no". The ${step} step still runs.`,
        `Set ${key}="false".`,
      )
    }
  }

  // KEENPIX_MODE reaches the app through env_file, but the transform service
  // pins KEENPIX_MODE=selfhost in docker-compose.yml.
  const mode = read('KEENPIX_MODE')
  if (mode.state === 'set' && mode.value === 'cloud') {
    add(
      'error',
      'env.mode-cloud',
      'KEENPIX_MODE is "cloud" in a self-host env file. The app would run in cloud mode while transform stays self-host, and cloud mode requires billing, email, and Cloudflare settings.',
      'Remove KEENPIX_MODE for a self-hosted instance.',
    )
  } else if (mode.state === 'set' && mode.value !== 'selfhost') {
    add(
      'error',
      'env.mode-invalid',
      'KEENPIX_MODE must be unset, "selfhost", or "cloud".',
      'Remove KEENPIX_MODE for a self-hosted instance.',
    )
  }

  const emailProvider = read('EMAIL_PROVIDER')
  const emailRequirements = {
    postmark: ['POSTMARK_API_KEY', 'POSTMARK_FROM'],
    resend: ['RESEND_API_KEY', 'RESEND_FROM'],
    smtp: ['SMTP_HOST', 'SMTP_FROM_EMAIL'],
  }
  if (emailProvider.state === 'missing' || emailProvider.state === 'empty') {
    add(
      'info',
      'env.email-disabled',
      'EMAIL_PROVIDER is unset, so verification, password reset, and invitation emails are not sent.',
      'Set EMAIL_PROVIDER and its credentials if teammates need email.',
    )
  } else if (emailProvider.state === 'set') {
    if (Object.hasOwn(emailRequirements, emailProvider.value)) {
      const required = emailRequirements[emailProvider.value]
      const missing = required.filter((key) => !isSet(key))
      if (missing.length > 0) {
        add(
          'error',
          'env.email-credentials',
          `The selected email provider requires ${missing.join(', ')}. The app refuses to start without these settings.`,
          `Set ${missing.join(' and ')}.`,
        )
      }
    } else {
      add(
        'error',
        'env.email-provider',
        'EMAIL_PROVIDER must be "postmark", "resend", or "smtp". The app refuses to start.',
      )
    }
  }

  // Pairs and groups the app and worker schemas require together.
  for (const group of [
    ['SMTP_USER', 'SMTP_PASSWORD'],
    ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'],
    ['KEENPIX_WORKBENCH_USERNAME', 'KEENPIX_WORKBENCH_PASSWORD'],
    [
      'CLOUDFLARE_SAAS_API_TOKEN',
      'CLOUDFLARE_SAAS_ZONE_ID',
      'CLOUDFLARE_SAAS_CNAME_TARGET',
      'CLOUDFLARE_SAAS_EDGE_SECRET',
    ],
  ]) {
    const present = group.filter(isSet)
    if (present.length > 0 && present.length < group.length) {
      add(
        'error',
        'env.incomplete-group',
        `${group.join(', ')} must be set together; only ${present.join(', ')} is set. The service that reads them refuses to start.`,
        `Set ${group.filter((key) => !present.includes(key)).join(', ')} or remove the others.`,
      )
    }
  }

  // Compose falls back to the bundled MaxIO credentials for each S3 value that
  // is unset, so an external endpoint without its own keys cannot authenticate.
  const endpoint = read('KEENPIX_CACHE_S3_ENDPOINT')
  if (endpoint.state === 'set' && !bundledMaxioPattern.test(endpoint.value)) {
    const missing = [
      'KEENPIX_CACHE_S3_ACCESS_KEY_ID',
      'KEENPIX_CACHE_S3_SECRET_ACCESS_KEY',
      'KEENPIX_CACHE_S3_BUCKET',
    ].filter((key) => !isSet(key))
    if (missing.length > 0) {
      add(
        'warn',
        'env.s3-partial',
        `KEENPIX_CACHE_S3_ENDPOINT points at external storage but ${missing.join(', ')} is unset, so Compose fills in the bundled MaxIO defaults.`,
        'Set all five KEENPIX_CACHE_S3_* values for the external bucket.',
      )
    }
  } else if (!isSet('KEENPIX_CACHE_S3_SECRET_ACCESS_KEY')) {
    add(
      'info',
      'env.maxio-default-credentials',
      'The bundled MaxIO cache uses its built-in default credentials.',
      'Set KEENPIX_CACHE_S3_ACCESS_KEY_ID and KEENPIX_CACHE_S3_SECRET_ACCESS_KEY if the Docker network is shared with untrusted workloads.',
    )
  }

  const urls = {}
  for (const key of ['KEENPIX_APP_URL', 'BETTER_AUTH_URL']) {
    const { state, value } = read(key)
    if (state !== 'set') {
      continue
    }
    try {
      const url = new URL(value)
      if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        throw new Error('protocol')
      }
      urls[key] = url
    } catch {
      add(
        'error',
        'env.url-invalid',
        `${key} is not an http(s) URL.`,
        `Set ${key} to the address people open, for example https://images.example.com.`,
      )
    }
  }
  if (
    urls.KEENPIX_APP_URL &&
    urls.BETTER_AUTH_URL &&
    urls.KEENPIX_APP_URL.origin !== urls.BETTER_AUTH_URL.origin
  ) {
    add(
      'warn',
      'env.url-mismatch',
      'KEENPIX_APP_URL and BETTER_AUTH_URL have different origins. Sign-in links and trusted origins use KEENPIX_APP_URL.',
      'Point both at the same public origin.',
    )
  }
  const publicUrl = urls.KEENPIX_APP_URL ?? urls.BETTER_AUTH_URL
  if (!publicUrl) {
    add(
      'info',
      'env.url-default',
      'Neither KEENPIX_APP_URL nor BETTER_AUTH_URL is set, so links point at http://localhost:3000.',
      'Set KEENPIX_APP_URL and BETTER_AUTH_URL to the public address before inviting anyone.',
    )
  } else if (['localhost', '127.0.0.1', '[::1]'].includes(publicUrl.hostname)) {
    add(
      'info',
      'env.url-localhost',
      'The public app URL is a localhost address. Emails and links only work on this machine.',
      'Set KEENPIX_APP_URL and BETTER_AUTH_URL to the public address for a shared install.',
    )
  }

  for (const key of ['KEENPIX_PORT', 'KEENPIX_DOCS_PORT']) {
    const { state, value } = read(key)
    if (
      state === 'set' &&
      !(portPattern.test(value) && Number(value) > 0 && Number(value) < 65_536)
    ) {
      add(
        'error',
        'env.port',
        `${key} is not a TCP port number.`,
        `Set ${key} to a number from 1 to 65535.`,
      )
    }
  }
  const effort = read('KEENPIX_AVIF_EFFORT')
  if (effort.state === 'set' && !['0', '1', '2', '3'].includes(effort.value)) {
    add(
      'error',
      'env.avif-effort',
      'The transform service cannot start with this KEENPIX_AVIF_EFFORT.',
      'Choose an integer from 0 to 3 or remove the setting for the default of 3.',
    )
  }
  const prefix = read('KEENPIX_QUEUE_PREFIX')
  if (prefix.state === 'set' && !queuePrefixPattern.test(prefix.value)) {
    add(
      'error',
      'env.queue-prefix',
      'KEENPIX_QUEUE_PREFIX must be a single hash tag.',
      'Use the same tag such as {keenpix} on the app and worker, or leave both unset for the default queue.',
    )
  }
  const concurrency = read('KEENPIX_WORKER_CONCURRENCY')
  if (
    concurrency.state === 'set' &&
    !positiveIntegerPattern.test(concurrency.value)
  ) {
    add(
      'error',
      'env.worker-concurrency',
      'KEENPIX_WORKER_CONCURRENCY must be a positive whole number. The worker refuses to start.',
    )
  }

  // docs: pin all four images to the same vX.Y.Z tag in production.
  const tags = imageVariables.map((key) => {
    const { state, value } = read(key)
    // Resolved at run time; reported under env.interpolated.
    if (state === 'interpolated') {
      return null
    }
    const image = state === 'set' ? value : 'default:latest'
    const lastSegment = image.slice(image.lastIndexOf('/') + 1)
    if (lastSegment.includes('@')) {
      return 'digest'
    }
    return lastSegment.includes(':')
      ? lastSegment.slice(lastSegment.indexOf(':') + 1)
      : 'latest'
  })
  if (tags.includes(null)) {
    // Nothing to compare.
  } else if (new Set(tags).size > 1) {
    add(
      'warn',
      'env.image-mixed',
      `Image tags differ across ${imageVariables.join(', ')}.`,
      'Pin all four images to the same vX.Y.Z release.',
    )
  } else if (tags[0] === 'latest') {
    add(
      'warn',
      'env.image-latest',
      'All images use the moving "latest" tag, so a pull can change versions, and run migrations, without notice.',
      'Pin all four KEENPIX_*_IMAGE variables to the same vX.Y.Z release.',
    )
  }

  return findings
}

// Text checks against a Compose file. They do not parse YAML; they look for
// the markers that older or edited copies of docker-compose.yml are missing.
export function checkCompose(text) {
  const findings = []
  const serviceNames = new Set(
    [...text.matchAll(serviceLinePattern)].map((match) => match[1]),
  )

  if (cloudModePattern.test(text)) {
    findings.push({
      id: 'compose.cloud',
      level: 'unknown',
      message:
        'This Compose file runs cloud mode. Environment checks target the self-host docker-compose.yml, so cloud-only settings were not checked.',
    })
  }
  for (const service of ['app', 'transform', 'worker', 'dragonfly']) {
    if (!serviceNames.has(service)) {
      findings.push({
        fix: 'Compare it with the docker-compose.yml from the release you run.',
        id: 'compose.missing-service',
        level: 'warn',
        message: `No "${service}" service found. ${service === 'worker' ? 'Without it, prewarm jobs wait in the queue forever.' : 'The stack does not match the supported layout.'}`,
      })
    }
  }
  if (serviceNames.has('dragonfly') && !text.includes('--dbfilename=')) {
    findings.push({
      fix: 'Add `--dbfilename=dump` to the dragonfly command, then remove old `dump-20*` files once it has restarted.',
      id: 'compose.dragonfly-snapshots',
      level: 'warn',
      message:
        'Dragonfly runs without --dbfilename, so each snapshot is a new file that nothing removes and the volume keeps growing.',
    })
  }
  if (findings.length === 0) {
    findings.push({
      id: 'compose.layout',
      level: 'ok',
      message:
        'Compose file has the app, transform, worker, and Dragonfly services and fixed snapshot names.',
    })
  }
  return findings
}
