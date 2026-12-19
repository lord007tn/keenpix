import {
  DelayedError,
  type Job,
  type PrewarmTransformJob,
} from '@keenpix/bullmq'
import dayjs from 'dayjs'

type PrewarmJob = Pick<
  Job<PrewarmTransformJob>,
  'attemptsStarted' | 'data' | 'moveToDelayed'
>
const RETRY_SECONDS = /^[1-9]\d?$/
// At Retry-After: 1, give a busy service 255 seconds across eight deferrals.
const MAX_CAPACITY_DEFERRALS = 8

export function createPrewarmProcessor({
  transformUrl,
  secret,
  timeoutMs,
}: {
  transformUrl: string
  secret: string
  timeoutMs: number
}) {
  return async (job: PrewarmJob, token?: string) => {
    const { data } = job
    const response = await fetch(
      new URL('/v1/transforms/prewarm', transformUrl),
      {
        body: JSON.stringify(data),
        headers: {
          authorization: `Bearer ${secret}`,
          'content-type': 'application/json',
          'x-correlation-id': data.correlationId,
        },
        method: 'POST',
        signal: AbortSignal.timeout(timeoutMs),
      },
    )
    if (!response.ok) {
      // The transform service declined to start work. Defer the individual
      // job without spending a failure attempt or occupying a worker slot.
      const retry = response.headers.get('retry-after')
      await response.body?.cancel()
      if (
        response.status === 503 &&
        token &&
        job.attemptsStarted <= MAX_CAPACITY_DEFERRALS &&
        retry &&
        RETRY_SECONDS.test(retry)
      ) {
        const seconds = Math.max(Number(retry), 2 ** (job.attemptsStarted - 1))
        await job.moveToDelayed(dayjs().add(seconds, 'second').valueOf(), token)
        throw new DelayedError()
      }
      throw new Error(`Prewarm transform failed with HTTP ${response.status}`)
    }
  }
}
