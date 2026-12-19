import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { getPlatformSuccessfulDeliveryCount } = vi.hoisted(() => ({
  getPlatformSuccessfulDeliveryCount: vi.fn(),
}))

vi.mock('@/data-access/usage', () => ({
  getPlatformSuccessfulDeliveryCount,
}))

describe('getPublicStats', () => {
  beforeEach(() => {
    vi.resetModules()
    getPlatformSuccessfulDeliveryCount.mockReset()
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('caches the production aggregate instead of querying on every visit', async () => {
    const { getPublicStats } = await import('./public-stats')
    getPlatformSuccessfulDeliveryCount.mockResolvedValue(17_099_838)

    await expect(getPublicStats()).resolves.toEqual({
      deliveredImages: 17_099_838,
    })
    await expect(getPublicStats()).resolves.toEqual({
      deliveredImages: 17_099_838,
    })
    expect(getPlatformSuccessfulDeliveryCount).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000)
    getPlatformSuccessfulDeliveryCount.mockResolvedValue(18_000_000)
    await expect(getPublicStats()).resolves.toEqual({
      deliveredImages: 18_000_000,
    })
  })

  it('shares the deadline and keeps a slow refresh alive for later visitors', async () => {
    const { getPublicStats } = await import('./public-stats')
    getPlatformSuccessfulDeliveryCount.mockImplementationOnce(
      () => new Promise((resolve) => setTimeout(() => resolve(123), 300)),
    )
    const first = getPublicStats()
    await vi.advanceTimersByTimeAsync(200)
    const second = getPublicStats()
    await vi.advanceTimersByTimeAsync(50)
    await expect(
      Promise.all([first, second, getPublicStats()]),
    ).resolves.toEqual([null, null, null])
    await vi.advanceTimersByTimeAsync(50)
    await expect(getPublicStats()).resolves.toEqual({ deliveredImages: 123 })
    expect(getPlatformSuccessfulDeliveryCount).toHaveBeenCalledOnce()
  })

  it.each([
    0, 300,
  ])('recovers after an aggregate rejects at %i ms', async (delay) => {
    const { getPublicStats } = await import('./public-stats')
    getPlatformSuccessfulDeliveryCount
      .mockImplementationOnce(
        () =>
          new Promise((_, reject) =>
            setTimeout(() => reject(new Error('unavailable')), delay),
          ),
      )
      .mockResolvedValueOnce(9)
    const first = getPublicStats()
    await vi.advanceTimersByTimeAsync(delay)
    await expect(first).resolves.toBeNull()
    await expect(getPublicStats()).resolves.toEqual({ deliveredImages: 9 })
  })
})
