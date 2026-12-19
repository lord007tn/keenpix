import { describe, expect, it, vi } from 'vitest'
import { createPrewarmProgress, getWorkerHealthDetails } from './health'

describe('getWorkerHealthDetails', () => {
  const waiting = { active: 0, waiting: 5, paused: false, rateLimitMs: -2 }
  it('fails readiness when the worker is running but no jobs start', async () => {
    const progress = createPrewarmProgress()
    expect(progress.stalled(waiting, 0)).toBe(false)
    expect(progress.stalled(waiting, 119_999)).toBe(false)
    const health = await getWorkerHealthDetails({
      environment: 'test',
      isShuttingDown: () => false,
      isWorkerRunning: () => true,
      pingQueue: vi.fn().mockResolvedValue('PONG'),
      checkStalled: () => Promise.resolve(progress.stalled(waiting, 120_000)),
    })
    expect(health.status).toBe('unhealthy')
    expect(health.components.queue.error).toContain('no active consumer')
    progress.started()
    expect(progress.stalled(waiting, 120_001)).toBe(false)
  })

  it.each([
    { waiting: 0 },
    { active: 1 },
    { paused: true },
    { rateLimitMs: 20_000 },
  ])('resets the timer when jobs cannot start or are active %o', (change) => {
    const progress = createPrewarmProgress()
    expect(progress.stalled(waiting, 0)).toBe(false)
    expect(progress.stalled({ ...waiting, ...change }, 121_000)).toBe(false)
    expect(progress.stalled(waiting, 122_000)).toBe(false)
  })

  it('is ready only when the consumer and queue are available', async () => {
    const health = await getWorkerHealthDetails({
      environment: 'test',
      checkStalled: vi.fn().mockResolvedValue(false),
      isShuttingDown: () => false,
      isWorkerRunning: () => true,
      pingQueue: vi.fn().mockResolvedValue('PONG'),
      uptime: () => 12,
    })

    expect(health).toMatchObject({
      components: {
        queue: { status: 'healthy' },
        worker: { status: 'healthy' },
      },
      environment: 'test',
      status: 'healthy',
      uptime: 12,
    })
    expect(health.timestamp).toEqual(expect.any(String))
  })

  it('fails closed during shutdown or a queue outage', async () => {
    await expect(
      getWorkerHealthDetails({
        environment: 'test',
        checkStalled: vi.fn().mockResolvedValue(false),
        isShuttingDown: () => true,
        isWorkerRunning: () => true,
        pingQueue: vi.fn().mockResolvedValue('PONG'),
      }),
    ).resolves.toMatchObject({
      components: { worker: { status: 'unhealthy' } },
      status: 'unhealthy',
    })

    await expect(
      getWorkerHealthDetails({
        environment: 'test',
        checkStalled: vi.fn().mockResolvedValue(false),
        isShuttingDown: () => false,
        isWorkerRunning: () => true,
        pingQueue: vi.fn().mockRejectedValue(new Error('offline')),
      }),
    ).resolves.toMatchObject({
      components: { queue: { status: 'unhealthy' } },
      status: 'unhealthy',
    })
  })
})
