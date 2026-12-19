import { InitError } from './errors.mjs'

// The managed delivery edge only routes ids of this shape (apps/delivery-edge).
const PROJECT_ID_RE = /^[a-z0-9][a-z0-9_-]{7,127}$/
// API keys use this prefix and must never reach generated client code.
const API_KEY_PREFIX = 'kp_'
const PUBLIC_HOST_RE =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/
const PRIVATE_SUFFIX_RE =
  /(?:^|\.)(?:local|localhost|internal|intranet|lan|home|corp|private|test|invalid|home\.arpa)$/

/** IP addresses and single-label names fail the hostname pattern. */
export function isPublicHostname(hostname) {
  return PUBLIC_HOST_RE.test(hostname) && !PRIVATE_SUFFIX_RE.test(hostname)
}

export function validateProjectId(projectId) {
  if (!PROJECT_ID_RE.test(projectId) || projectId.startsWith(API_KEY_PREFIX)) {
    throw new InitError(
      'invalid-project-id',
      '--project-id must be 8 to 128 lowercase letters, digits, hyphens or underscores, and not an API key. Copy it from Settings > General > Project ID.',
    )
  }
  return projectId
}

export function validateAllowedHosts(hosts) {
  const normalized = hosts.map((host) => host.trim().toLowerCase())
  if (!normalized.every(isPublicHostname)) {
    throw new InitError(
      'invalid-host',
      '--allow-host must be a public hostname such as images.example.com, without a scheme, port, path or wildcard.',
    )
  }
  return [...new Set(normalized)].sort()
}
