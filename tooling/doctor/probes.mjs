import { request } from 'node:http'
import { isIP } from 'node:net'

// Each service is probed at one fixed, read-only path. The operator chooses
// only the loopback origin; the doctor never builds other requests.
export const probeTargets = {
  app: { label: 'App', path: '/api/health' },
  transform: { label: 'Transform', path: '/health/ready' },
  worker: { label: 'Worker', path: '/health/details' },
  docs: { label: 'Docs', path: '/health' },
}

const maxBodyBytes = 64 * 1024
const ipv6BracketsPattern = /^\[(.*)\]$/

export class ProbeUrlError extends Error {}

function isLoopbackAddress(hostname) {
  const address = hostname.replace(ipv6BracketsPattern, '$1')
  if (isIP(address) === 4) {
    return address.startsWith('127.')
  }
  return isIP(address) === 6 && address === '::1'
}

// Accepts http://127.x.x.x:port or http://[::1]:port with no path, query,
// fragment, or credentials. Host names such as `localhost` are refused because
// they are resolved outside the doctor's control.
export function parseProbeOrigin(raw, name) {
  let url
  try {
    url = new URL(raw)
  } catch {
    throw new ProbeUrlError(`--${name}-url is not a URL.`)
  }
  if (url.protocol !== 'http:') {
    throw new ProbeUrlError(`--${name}-url must use http://.`)
  }
  if (!isLoopbackAddress(url.hostname)) {
    throw new ProbeUrlError(
      `--${name}-url must be a loopback IP such as http://127.0.0.1:3000.`,
    )
  }
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/'
  ) {
    throw new ProbeUrlError(
      `--${name}-url must be an origin only, with no path, query, or credentials.`,
    )
  }
  return {
    hostname: url.hostname.replace(ipv6BracketsPattern, '$1'),
    origin: url.origin,
    port: url.port || '80',
  }
}

// One GET with a hard deadline. node:http never follows redirects, and
// `agent: false` keeps proxy settings and pooled sockets out of the request.
export function getJson(origin, path, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false
    const finish = (result) => {
      if (!settled) {
        settled = true
        clearTimeout(deadline)
        resolve(result)
      }
    }
    const req = request(
      {
        agent: false,
        headers: { accept: 'application/json' },
        host: origin.hostname,
        method: 'GET',
        path,
        port: origin.port,
      },
      (res) => {
        const chunks = []
        let size = 0
        res.on('data', (chunk) => {
          size += chunk.length
          if (size > maxBodyBytes) {
            req.destroy()
            finish({ error: 'too-large', status: res.statusCode })
            return
          }
          chunks.push(chunk)
        })
        res.on('end', () => {
          let body
          try {
            body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
          } catch {
            body = undefined
          }
          finish({ body, status: res.statusCode })
        })
        res.on('error', () => finish({ error: 'connection' }))
      },
    )
    const deadline = setTimeout(() => {
      req.destroy()
      finish({ error: 'timeout' })
    }, timeoutMs)
    req.on('error', (error) =>
      finish({
        error: error.code === 'ECONNREFUSED' ? 'refused' : 'connection',
      }),
    )
    req.end()
  })
}

const transportMessages = {
  connection: 'the connection failed',
  refused: 'nothing is listening there',
  timeout: 'it did not answer in time',
  'too-large': 'the response was larger than a health payload should be',
}

// Turns one probe result into findings. Messages quote only fields from the
// documented health payloads, never the raw body.
export function describeProbe(service, origin, result, timeoutMs) {
  const { label, path } = probeTargets[service]
  const where = `${origin.origin}${path}`
  const id = `probe.${service}`

  if (result.error) {
    return [
      {
        fix:
          result.error === 'refused'
            ? `Check that the ${service} port is published on this host (the bundled Compose file publishes only app and docs), or run the probe inside the container.`
            : `Check the ${service} container logs. The probe waited ${timeoutMs} ms.`,
        id,
        level: 'error',
        message: `${label} probe ${where} failed: ${transportMessages[result.error]}.`,
      },
    ]
  }
  if (result.status >= 300 && result.status < 400) {
    return [
      {
        fix: 'Point the doctor at the service port itself, not at a proxy.',
        id,
        level: 'error',
        message: `${label} probe ${where} answered with a redirect (HTTP ${result.status}), which the doctor does not follow.`,
      },
    ]
  }
  if (result.status === 404) {
    return [
      {
        fix: `Make sure the URL is the ${service} service port, not another service or the public hostname.`,
        id,
        level: 'error',
        message: `${label} probe ${where} returned 404. This is not the ${service} service.`,
      },
    ]
  }

  const body = result.body
  const failed = result.status < 200 || result.status >= 300
  const unrecognized = {
    id,
    level: failed ? 'error' : 'unknown',
    message: failed
      ? `${label} probe ${where} failed with HTTP ${result.status}.`
      : `${label} returned HTTP ${result.status} without a recognized health payload.`,
  }
  if (typeof body !== 'object' || body === null) {
    return [unrecognized]
  }

  if (service === 'app') {
    const findings = []
    if (body.status === 'shutting_down') {
      findings.push({
        fix: 'Wait for the restart to finish, then run the doctor again.',
        id,
        level: 'error',
        message: `${label} is shutting down and refusing new traffic.`,
      })
    } else if (body.status === 'degraded') {
      findings.push({
        fix: 'Check POSTGRES_PASSWORD and `docker compose logs postgres app`. A password changed after the volume was created does not apply to Postgres.',
        id,
        level: 'error',
        message: `${label} reports "degraded": its database check failed.`,
      })
    } else if (!failed && body.ok === true) {
      findings.push({
        id,
        level: 'ok',
        message: `${label} is healthy and its database answers.`,
      })
    } else {
      findings.push(unrecognized)
    }
    if (body.checks?.prewarmQueue?.status === 'unavailable') {
      findings.push({
        fix: 'Check that the dragonfly container is running and `docker compose logs dragonfly`.',
        id: 'probe.app-queue',
        level: 'error',
        message: 'The app cannot reach the prewarm queue (Dragonfly).',
      })
    }
    return findings
  }

  if (service === 'docs') {
    return !failed && body.ok === true && body.service === 'docs'
      ? [{ id, level: 'ok', message: `${label} is healthy.` }]
      : [unrecognized]
  }
  if (body.status !== 'unhealthy' && (failed || body.status !== 'healthy')) {
    return [unrecognized]
  }
  if (service === 'transform') {
    if (body.status === 'healthy') {
      return [
        {
          id,
          level: 'ok',
          message: `${label} is ready: database and durable cache probes pass.`,
        },
      ]
    }
    const failing = ['database', 'cache'].filter(
      (name) => body.components?.[name] === false,
    )
    return [
      {
        fix: failing.includes('cache')
          ? 'Check the maxio container or your external KEENPIX_CACHE_S3_* settings, and cache-disk space.'
          : 'Check POSTGRES_PASSWORD and `docker compose logs transform postgres`.',
        id,
        level: 'error',
        message: `${label} is not ready${failing.length ? `: ${failing.join(' and ')} probe failed` : ''}.`,
      },
    ]
  }

  if (service === 'worker') {
    if (body.status === 'healthy') {
      return [
        {
          id,
          level: 'ok',
          message: `${label} is consuming the queue and reports no stall.`,
        },
      ]
    }
    const problems = ['queue', 'worker'].filter(
      (name) => body.components?.[name]?.status === 'unhealthy',
    )
    return [
      {
        fix: 'Check `docker compose logs worker transform dragonfly` and that KEENPIX_WORKER_SECRET is the same for app, transform, and worker.',
        id,
        level: 'error',
        message: `${label} is not ready${problems.length ? ` (${problems.join('; ')})` : ''}.`,
      },
    ]
  }

  return [unrecognized]
}

// Reads the queue counts from an app health payload, or nothing when absent.
export function readQueueSample(body, at) {
  const queue = body?.checks?.prewarmQueue
  if (!queue || queue.status !== 'ready') {
    return
  }
  const count = (value) => (Number.isFinite(value) ? value : 0)
  return {
    active: count(queue.active),
    at,
    delayed: count(queue.delayed),
    failed: count(queue.failed),
    waiting: count(queue.waiting),
  }
}

// The worker's own detector (apps/worker/src/health.ts) already ignores paused
// and rate-limited queues and waits two minutes before calling a stall.
export function readWorkerStall(body) {
  if (typeof body !== 'object' || body === null) {
    return 'unknown'
  }
  const queueError = body.components?.queue?.error
  if (
    typeof queueError === 'string' &&
    queueError.includes('no active consumer')
  ) {
    return 'stalled'
  }
  if (body.components?.worker?.status === 'unhealthy') {
    return 'unavailable'
  }
  return body.status === 'healthy' &&
    body.components?.queue?.status === 'healthy' &&
    body.components?.worker?.status === 'healthy'
    ? 'clear'
    : 'unknown'
}
