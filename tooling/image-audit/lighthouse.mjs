// Reads saved Lighthouse JSON, plain or wrapped in a PageSpeed Insights
// response, and compares two runs of one page on one device. A value the
// report does not contain stays undefined.

const devices = ['desktop', 'mobile']
const unusableModes = ['error', 'manual', 'notApplicable']

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function readAuditValue(audit, read) {
  if (!isObject(audit) || unusableModes.includes(audit.scoreDisplayMode)) {
    return
  }
  const value = read(audit)
  return Number.isFinite(value) && value >= 0 ? Math.round(value) : undefined
}

function readWastedBytes({ details }) {
  if (!isObject(details)) {
    return
  }
  if (details.overallSavingsBytes !== undefined) {
    return details.overallSavingsBytes
  }
  if (
    !(
      ['opportunity', 'table'].includes(details.type) &&
      Array.isArray(details.items)
    )
  ) {
    return
  }
  let total = 0
  for (const item of details.items) {
    // One unreadable row makes the total unknown, not smaller.
    if (
      !(
        isObject(item) &&
        Number.isFinite(item.wastedBytes) &&
        item.wastedBytes >= 0
      )
    ) {
      return
    }
    total += item.wastedBytes
  }
  return total
}

/** Returns the values a comparison needs, or undefined for non-Lighthouse JSON. */
export function readLighthouseRun(value) {
  const report = isObject(value?.lighthouseResult)
    ? value.lighthouseResult
    : value
  if (
    !(
      isObject(report) &&
      typeof report.lighthouseVersion === 'string' &&
      report.lighthouseVersion.trim() &&
      isObject(report.audits)
    )
  ) {
    return
  }
  const settings = isObject(report.configSettings) ? report.configSettings : {}
  const device = settings.formFactor ?? settings.emulatedFormFactor
  const finalUrl = report.finalDisplayedUrl ?? report.finalUrl
  return {
    device: devices.includes(device) ? device : undefined,
    // Lighthouse before v7 writes NO_ERROR when a run succeeded.
    failed:
      isObject(report.runtimeError) && report.runtimeError.code !== 'NO_ERROR',
    finalUrl:
      typeof finalUrl === 'string' &&
      URL.canParse(finalUrl) &&
      ['http:', 'https:'].includes(new URL(finalUrl).protocol)
        ? finalUrl
        : undefined,
    lighthouseVersion: report.lighthouseVersion,
    lcpMs: readAuditValue(
      report.audits['largest-contentful-paint'],
      (audit) => audit.numericValue,
    ),
    throttling:
      typeof settings.throttlingMethod === 'string'
        ? settings.throttlingMethod
        : undefined,
    wastedBytes: readAuditValue(
      report.audits['image-delivery-insight'],
      readWastedBytes,
    ),
  }
}

export const lighthouseMetrics = [
  { key: 'wastedBytes', name: 'imageDeliveryWastedBytes' },
  { key: 'lcpMs', name: 'lcpMs' },
]

/**
 * Compares two runs that the caller has confirmed share a device and final
 * URL. A metric fails only when it has a limit and grew by more than it.
 */
export function compareLighthouseRuns(before, after, limits) {
  const metrics = {}
  for (const { key, name } of lighthouseMetrics) {
    const limit = limits[name]
    const known = before[key] !== undefined && after[key] !== undefined
    const change = known ? after[key] - before[key] : null
    let status = 'unavailable'
    if (known && limit === undefined) {
      status = 'not-checked'
    } else if (known) {
      status = change > limit ? 'failed' : 'passed'
    }
    metrics[name] = {
      after: after[key] ?? null,
      before: before[key] ?? null,
      change,
      maxIncrease: limit ?? null,
      status,
    }
  }
  return { device: before.device, metrics, version: 1 }
}
