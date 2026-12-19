// Decides whether the prewarm queue is moving from a few app health samples.
// The app's counts cannot show a paused or rate-limited queue, so the doctor
// only calls a stall when the worker's own detector agrees. Otherwise it says
// what it saw and what it could not rule out.
//
// samples: [{ at, active, waiting, delayed, failed }] in time order.
// The later worker verdict supersedes earlier app snapshots.
export function assessQueueProgress(samples, workerStall) {
  const findings = []
  if (workerStall === 'unavailable') {
    findings.push({
      id: 'queue.worker-unavailable',
      level: 'error',
      message:
        'The worker reports it is not accepting jobs. Check worker readiness before interpreting queue progress.',
    })
  } else if (workerStall === 'stalled') {
    findings.push({
      fix: 'Restart the worker (`docker compose restart worker`) and check its logs; Workbench shows the waiting jobs.',
      id: 'queue.stalled',
      level: 'error',
      message:
        'The worker reports prewarm jobs waiting with no active consumer for at least two minutes.',
    })
  }

  if (samples.length === 0) {
    return findings
  }
  const first = samples[0]
  const last = samples.at(-1)
  const seconds = Math.round((last.at - first.at) / 1000)

  const newFailures = last.failed - first.failed
  if (newFailures > 0) {
    findings.push({
      fix: 'Open Workbench or `docker compose logs worker transform` to see why jobs fail.',
      id: 'queue.failures',
      level: 'warn',
      message: `${newFailures} prewarm job${newFailures === 1 ? '' : 's'} failed during the ${seconds}s observation.`,
    })
  }
  if (workerStall === 'stalled' || workerStall === 'unavailable') {
    return findings
  }

  const allIdle = samples.every((sample) => sample.waiting === 0)
  const sawActive = samples.some((sample) => sample.active > 0)
  const waitingDropped = samples.some(
    (sample, index) => index > 0 && sample.waiting < samples[index - 1].waiting,
  )

  if (allIdle) {
    findings.push({
      id: 'queue.progress',
      level: 'ok',
      message: sawActive
        ? 'Prewarm queue has no waiting jobs; active jobs are running.'
        : `Prewarm queue is idle (no waiting jobs${last.delayed ? `, ${last.delayed} delayed for retry` : ''}).`,
    })
    return findings
  }

  if (sawActive || waitingDropped || newFailures > 0) {
    findings.push({
      id: 'queue.progress',
      level: 'ok',
      message:
        samples.length > 1
          ? `Prewarm queue is moving: ${last.waiting} waiting, ${last.active} active after ${seconds}s.`
          : `Prewarm queue has ${last.waiting} waiting and ${last.active} active jobs.`,
    })
    return findings
  }

  if (samples.length === 1) {
    findings.push({
      fix: 'Run again with --observe 4 to see whether the jobs start.',
      id: 'queue.snapshot',
      level: 'info',
      message: `${last.waiting} prewarm jobs are waiting and none are active at this moment. One sample cannot show progress.`,
    })
    return findings
  }

  if (workerStall === 'clear') {
    findings.push({
      fix: 'Check in Workbench whether the queue is paused or rate-limited.',
      id: 'queue.not-moving',
      level: 'info',
      message: `${last.waiting} prewarm jobs did not move in ${seconds}s, but the worker reports no stall. The queue is likely paused or rate-limited, or the wait is shorter than the worker's two-minute threshold.`,
    })
    return findings
  }

  findings.push({
    fix: 'Pass --worker-url, or run `docker compose exec worker node -e "fetch(\'http://127.0.0.1:3001/health/details\').then(r=>r.text()).then(console.log)"`.',
    id: 'queue.not-moving',
    level: 'unknown',
    message: `${last.waiting} prewarm jobs did not move in ${seconds}s. Without the worker's view this could be a stalled worker or a paused or rate-limited queue.`,
  })
  return findings
}
