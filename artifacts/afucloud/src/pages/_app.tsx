import { useState } from 'react';
import type { AppProps } from 'next/app';
import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from 'next-themes';
import { TooltipProvider } from '@/components/ui/tooltip';
import { Toaster } from '@/components/ui/toaster';
import { setBaseUrl } from '@workspace/api-client-react';
import { clearLegacyAuthTokens } from '@/lib/auth-session';
import { LIVE_REFETCH_MS } from '@/lib/live-query';
import { SeoHead } from '@/components/seo-head';
import { getPublicSiteUrl } from '@/lib/public-site-url';
import '@/index.css';

const configuredApiBase =
  process.env.NEXT_PUBLIC_API_BASE_URL || process.env.VITE_API_BASE_URL || 'https://api.afuchat.com/afucloud';
setBaseUrl(process.env.NODE_ENV === 'production' ? configuredApiBase : null);
if (typeof window !== 'undefined') clearLegacyAuthTokens();

/**
 * Everything the dashboard shows stays live: each query polls on the house
 * interval, and any action that succeeds invalidates the whole cache so its
 * effect appears on every open screen at once instead of after a reload.
 */
function createDashboardQueryClient(): QueryClient {
  let client: QueryClient;
  const mutationCache = new MutationCache({
    onSuccess: () => {
      void client.invalidateQueries();
    },
  });
  client = new QueryClient({
    mutationCache,
    defaultOptions: {
      queries: {
        retry: 1,
        staleTime: 0,
        refetchOnMount: 'always',
        refetchOnWindowFocus: true,
        refetchOnReconnect: true,
        refetchInterval: LIVE_REFETCH_MS,
        refetchIntervalInBackground: false,
      },
    },
  });
  return client;
}

export default function AfuCloudApp({ Component, pageProps }: AppProps) {
  const [queryClient] = useState(createDashboardQueryClient);
  // Pages are statically exported, so they no longer hand the site URL down as a
  // prop: it comes from the build-time public env instead.
  const siteUrl = (pageProps as { siteUrl?: string | null }).siteUrl ?? getPublicSiteUrl();

  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider attribute="class" defaultTheme="dark" enableSystem={false} disableTransitionOnChange>
        <TooltipProvider>
          <SeoHead siteUrl={siteUrl} />
          <Component {...pageProps} />
          <Toaster />
        </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
}