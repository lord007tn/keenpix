import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { getAnalyticsFn } from '@/functions/analytics'
import type { HistoricalAnalyticsRange } from '@/shared/types'

// Analytics payload, fetched client-side with stale-while-revalidate.
// Never carry results across projects or into/out of a status investigation.
// Otherwise a different set of paths could be copied under the new filters.
export function useAnalyticsQuery(params: {
  country?: string[]
  domain?: string[]
  format?: string[]
  from?: string
  outcome?: string[]
  project?: string
  range: HistoricalAnalyticsRange
  status?: string[]
  to?: string
}) {
  const query = useQuery({
    queryKey: [
      'analytics',
      params.range,
      params.project,
      params.country,
      params.domain,
      params.format,
      params.from,
      params.outcome,
      params.status,
      params.to,
    ],
    queryFn: () => getAnalyticsFn({ data: params }),
    placeholderData: (previousData, previousQuery) => {
      const previousStatus = previousQuery?.queryKey[8]
      if (
        previousQuery?.queryKey[2] !== params.project ||
        params.status?.length ||
        (Array.isArray(previousStatus) && previousStatus.length)
      ) {
        return
      }
      return previousData
    },
    staleTime: 30_000,
  })
  // The server lists options independently of the active filters. Keep only
  // that metadata through a pending or failed request within this project.
  const [filters, setFilters] = useState({
    project: params.project,
    available: query.data?.available,
  })
  const available =
    query.data?.available ??
    (filters.project === params.project ? filters.available : undefined)
  if (filters.project !== params.project || filters.available !== available) {
    setFilters({ project: params.project, available })
  }
  return {
    available,
    data: query.data,
    isPending: query.isPending,
    isFetching: query.isFetching,
    isError: query.isError,
    refetch: query.refetch,
  }
}
