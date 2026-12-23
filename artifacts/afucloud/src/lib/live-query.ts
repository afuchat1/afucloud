import type { QueryKey } from '@tanstack/react-query';

/**
 * How often the dashboard re-reads data that something other than this tab can
 * change (a build finishing, a domain order settling, a teammate's edit). Every
 * query gets it by default, so a screen never shows stale data for long.
 */
export const LIVE_REFETCH_MS = 10_000;

export function liveQueryOptions(queryKey: QueryKey) {
  return {
    queryKey,
    refetchInterval: LIVE_REFETCH_MS,
    refetchIntervalInBackground: false,
    refetchOnMount: 'always' as const,
    refetchOnWindowFocus: true,
  };
}
