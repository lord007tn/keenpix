import dayjs from 'dayjs'
import type { BillingState } from '@/actions/billing'

export function projectDelivery(
  data: Pick<
    BillingState,
    'billingSource' | 'usage' | 'status' | 'currentPeriodEnd'
  >,
  now = dayjs(),
) {
  const { usage, currentPeriodEnd } = data
  if (
    data.billingSource !== 'polar' ||
    data.status !== 'active' ||
    !currentPeriodEnd ||
    !usage.includedBytes ||
    usage.bandwidthBytes <= 0
  ) {
    return
  }
  const start = dayjs(usage.periodStart)
  const end = dayjs(currentPeriodEnd)
  const elapsed = now.diff(start)
  if (
    !(start.isValid() && end.isValid()) ||
    elapsed < 86_400_000 ||
    !end.isAfter(now)
  ) {
    return
  }
  const estimate = Math.round(
    (usage.bandwidthBytes * end.diff(start)) / elapsed,
  )
  return { estimate, excess: Math.max(0, estimate - usage.includedBytes) }
}
