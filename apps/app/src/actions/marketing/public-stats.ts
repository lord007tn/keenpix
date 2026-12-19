import dayjs from 'dayjs'
import { getPlatformSuccessfulDeliveryCount } from '@/data-access/usage'

const CACHE_HOURS = 24
const WAIT_MS = 250
let pending: Promise<{ deliveredImages: number } | null> | undefined
let cachedStats = {
  deliveredImages: 0,
  expiresAt: dayjs(0),
}

// One refresh and one wait budget per process. After the deadline, visitors
// skip the optional count while the original query finishes filling the cache.
export function getPublicStats() {
  if (
    cachedStats.deliveredImages > 0 &&
    dayjs().isBefore(cachedStats.expiresAt)
  ) {
    return Promise.resolve({ deliveredImages: cachedStats.deliveredImages })
  }

  if (!pending) {
    let timer: ReturnType<typeof setTimeout>
    const deadline = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), WAIT_MS)
      timer.unref?.()
    })
    const refresh = getPlatformSuccessfulDeliveryCount()
      .then((deliveredImages) => {
        cachedStats = {
          deliveredImages,
          expiresAt: dayjs().add(CACHE_HOURS, 'hours'),
        }
        return { deliveredImages }
      })
      .catch(() => null)
      .finally(() => {
        clearTimeout(timer)
        pending = undefined
      })
    pending = Promise.race([refresh, deadline])
  }
  return pending
}
