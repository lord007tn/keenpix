import dayjs from 'dayjs'
import { describe, expect, it } from 'vitest'
import { projectDelivery } from './project-delivery'

const period = {
  billingSource: 'polar',
  status: 'active',
  currentPeriodEnd: '2026-12-01T00:00:00Z',
  usage: {
    periodStart: '2026-11-01T00:00:00Z',
    includedBytes: 1000,
    bandwidthBytes: 400,
    overageBytes: 0,
    overageCostCents: 0,
    projects: { used: 1, limit: 5 },
    seats: { used: 1, limit: null, pending: 0 },
    customDomains: { used: 0, limit: 0 },
  },
} as const
describe('delivery pace', () => {
  it('projects managed bytes and separates the excess from usage so far', () => {
    expect(projectDelivery(period, dayjs('2026-11-11T00:00:00Z'))).toEqual({
      estimate: 1200,
      excess: 200,
    })
    expect(projectDelivery(period, dayjs('2026-11-21T00:00:00Z'))).toEqual({
      estimate: 600,
      excess: 0,
    })
  })
  it('withholds projections for trials, grants, missing dates, early and closed periods', () => {
    const now = dayjs('2026-11-11T00:00:00Z')
    expect(
      projectDelivery({ ...period, status: 'trialing' }, now),
    ).toBeUndefined()
    expect(
      projectDelivery({ ...period, billingSource: 'admin_grant' }, now),
    ).toBeUndefined()
    expect(
      projectDelivery({ ...period, currentPeriodEnd: null }, now),
    ).toBeUndefined()
    expect(
      projectDelivery(period, dayjs('2026-11-01T23:59:00Z')),
    ).toBeUndefined()
    expect(
      projectDelivery(period, dayjs(period.currentPeriodEnd)),
    ).toBeUndefined()
  })
})
