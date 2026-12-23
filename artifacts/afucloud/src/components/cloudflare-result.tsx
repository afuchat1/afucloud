import { useEffect } from 'react';
import { useRouter } from 'next/router';
import { useToast } from '@/hooks/use-toast';

// Messages for the `?cloudflare=` result the OAuth callback appends when it
// sends the person back to the dashboard.
const RESULTS: Record<string, { title: string; description: string; failed?: boolean }> = {
  connected: {
    title: 'Cloudflare connected',
    description: 'AfuCloud can now manage DNS records in the zones you authorized.',
  },
  denied: {
    title: 'Cloudflare authorization cancelled',
    description: 'No access was granted. You can connect again whenever you are ready.',
    failed: true,
  },
  failed: {
    title: 'Cloudflare connection failed',
    description: 'Cloudflare authorized the request, but AfuCloud could not save the connection. Please connect again.',
    failed: true,
  },
  expired: {
    title: 'Cloudflare connection expired',
    description: 'The authorization link expired before it was completed. Start the connection again.',
    failed: true,
  },
};

/**
 * Shows the outcome of a Cloudflare authorization that just returned to the
 * dashboard, then removes the parameter so a refresh does not repeat it.
 */
export function CloudflareResultToast() {
  const router = useRouter();
  const { toast } = useToast();
  const result = typeof router.query.cloudflare === 'string' ? router.query.cloudflare : null;

  useEffect(() => {
    if (!result || !router.isReady) return;
    const message = RESULTS[result];
    if (message) {
      toast({
        title: message.title,
        description: message.description,
        ...(message.failed ? { variant: 'destructive' as const } : {}),
      });
    }
    const rest = { ...router.query };
    delete rest.cloudflare;
    void router.replace({ pathname: router.pathname, query: rest }, undefined, { shallow: true });
    // Only react to a new result value; router identity changes every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result, router.isReady]);

  return null;
}
