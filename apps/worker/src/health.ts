import dayjs from 'dayjs'

const HEALTH_CHECK_TIMEOUT_MS = 2000
const NO_PROGRESS_MS = 120_000

// A live connection and Worker.isRunning() can both survive a stalled
// consumer. Only count time when waiting jobs are eligible to start.
export function createPrewarmProgress() {
  let idleSince: number | undefined
  return {
    started() {
      idleSince = undefined
    },
    stalled(
      state: {
        active: number
        waiting: number
        paused: boolean
        rateLimitMs: number
      },
      now = performance.now(),
    ) {
      if (
        state.active ||
        !state.waiting ||
        state.paused ||
        state.rateLimitMs > 0
      ) {
        idleSince = undefined
        return false
      }
      idleSince ??= now
      return now - idleSince >= NO_PROGRESS_MS
    },
  }
}

interface WorkerHealthDependencies {
  checkStalled: () => Promise<boolean>
  environment: string
  isShuttingDown: () => boolean
  isWorkerRunning: () => boolean
  pingQueue: () => Promise<string>
  uptime?: () => number
}

interface HealthComponent {
  error?: string
  latencyMs?: number
  status: 'healthy' | 'unhealthy'
}

async function checkQueue({
  pingQueue,
  checkStalled,
}: WorkerHealthDependencies) {
  let timeout: NodeJS.Timeout | undefined
  const startedAt = performance.now()

  try {
    const [response, stalled] = await Promise.race([
      Promise.all([pingQueue(), checkStalled()]),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(
          () => reject(new Error('Health check timed out')),
          HEALTH_CHECK_TIMEOUT_MS,
        )
      }),
    ])
    if (response !== 'PONG') {
      throw new Error('Unexpected queue response')
    }
    if (stalled) {
      return {
        error:
          'Prewarm jobs are waiting with no active consumer for two minutes',
        status: 'unhealthy' as const,
      }
    }
    return {
      latencyMs: Math.round(performance.now() - startedAt),
      status: 'healthy' as const,
    }
  } catch (error) {
    return {
      error:
        error instanceof Error && error.message === 'Health check timed out'
          ? error.message
          : 'Connection failed',
      status: 'unhealthy' as const,
    }
  } finally {
    if (timeout) {
      clearTimeout(timeout)
    }
  }
}

export async function getWorkerHealthDetails(
  dependencies: WorkerHealthDependencies,
) {
  const queue = await checkQueue(dependencies)
  const worker: HealthComponent =
    !dependencies.isShuttingDown() && dependencies.isWorkerRunning()
      ? { status: 'healthy' }
      : { error: 'Worker is not accepting jobs', status: 'unhealthy' }
  const status =
    queue.status === 'healthy' && worker.status === 'healthy'
      ? ('healthy' as const)
      : ('unhealthy' as const)

  return {
    components: { queue, worker },
    environment: dependencies.environment,
    status,
    timestamp: dayjs().toISOString(),
    uptime: (dependencies.uptime ?? process.uptime)(),
  }
}
