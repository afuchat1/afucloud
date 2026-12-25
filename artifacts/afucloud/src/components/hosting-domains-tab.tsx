import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useToast } from '@/hooks/use-toast';
import { hostingFetch } from '@/lib/hosting-client';
import { dnsRecordName, dnsRecords, dnsRecordTargets, dnsRecordValues } from '@/lib/hosting-dns-record';
import { CheckCircle2, Copy, ExternalLink, Globe, Loader2, Settings2, Trash2 } from 'lucide-react';

export type HostingDomain = {
  id: string;
  hostname: string;
  verificationStatus: string;
  sslStatus: string;
  apex?: boolean;
  dnsRecord: { type: string; name: string; value: string; values?: string[] };
  dns?: { configured: boolean; message: string };
  www?: HostingDomain | null;
  wwwRedirect?: { configured: boolean; message: string } | null;
};

type Props = {
  projectId: string;
};

export function HostingDomainsTab({ projectId }: Props) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [hostname, setHostname] = useState('');
  const [forwardWww, setForwardWww] = useState(true);
  const [managedId, setManagedId] = useState<string | null>(null);

  const domainsQuery = useQuery({
    queryKey: ['hosting', 'domains', projectId],
    queryFn: () => hostingFetch<HostingDomain[]>(`/v1/hosting/projects/${projectId}/domains`),
  });

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['hosting', 'domains', projectId] });
  };

  const addMutation = useMutation({
    mutationFn: () =>
      hostingFetch<HostingDomain>(`/v1/hosting/projects/${projectId}/domains`, {
        method: 'POST',
        body: JSON.stringify({ hostname, forwardWww }),
      }),
    onSuccess: (domain) => {
      setHostname('');
      invalidate();
      toast({
        title: 'Domain added',
        description: [
          domain.dns?.message ??
            `Point ${domain.dnsRecord.type === 'A' ? 'an' : 'a'} ${domain.dnsRecord.type} record for ${domain.hostname} at ${dnsRecordValues(domain).join(' and ')}, then check the status.`,
          domain.www ? `www.${domain.hostname} was added too.` : '',
          domain.wwwRedirect?.message ?? '',
        ]
          .filter(Boolean)
          .join(' '),
      });
    },
    onError: (error: Error) => {
      toast({ title: 'Could not add the domain', description: error.message, variant: 'destructive' });
    },
  });

  const verifyMutation = useMutation({
    mutationFn: (domainId: string) =>
      hostingFetch<HostingDomain>(`/v1/hosting/projects/${projectId}/domains/${domainId}/verify`, { method: 'POST' }),
    onSuccess: (domain) => {
      invalidate();
      toast({
        title: domain.verificationStatus === 'verified' ? 'Domain verified' : 'Still verifying',
        description:
          domain.verificationStatus === 'verified'
            ? `${domain.hostname} now serves this site.`
            : `AfuCloud has not confirmed ${domain.hostname} yet. DNS changes can take a few minutes.`,
      });
    },
    onError: (error: Error) => {
      toast({ title: 'Verification failed', description: error.message, variant: 'destructive' });
    },
  });

  const removeMutation = useMutation({
    mutationFn: (domainId: string) =>
      hostingFetch<{ message: string }>(`/v1/hosting/projects/${projectId}/domains/${domainId}`, { method: 'DELETE' }),
    onSuccess: () => {
      invalidate();
      toast({ title: 'Domain removed', description: 'The custom domain was detached from this site.' });
    },
    onError: (error: Error) => {
      toast({ title: 'Could not remove the domain', description: error.message, variant: 'destructive' });
    },
  });

  const domains = domainsQuery.data ?? [];

  const copy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast({ title: 'Copied', description: value });
    } catch {
      toast({ title: 'Copy failed', description: 'Select the value and copy it manually.', variant: 'destructive' });
    }
  };

  return (
    <div className="space-y-5">
      <form
        className="space-y-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (hostname.trim()) addMutation.mutate();
        }}
      >
        <Label htmlFor="custom-domain">Custom domain</Label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input
            id="custom-domain"
            placeholder="example.com"
            value={hostname}
            onChange={(event) => setHostname(event.target.value)}
            autoComplete="off"
            data-testid="input-custom-domain"
          />
          <Button
            type="submit"
            className="gap-1.5"
            disabled={addMutation.isPending || !hostname.trim()}
            data-testid="button-add-domain"
          >
            {addMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Globe className="h-4 w-4" />}
            {addMutation.isPending ? 'Adding…' : 'Add domain'}
          </Button>
        </div>
        <label
          htmlFor="forward-www"
          className="flex items-start gap-2 text-xs text-muted-foreground"
          data-testid="label-forward-www"
        >
          <Checkbox
            id="forward-www"
            checked={forwardWww}
            onCheckedChange={(checked) => setForwardWww(checked === true)}
            className="mt-0.5"
            data-testid="checkbox-forward-www"
          />
          <span>
            Serve www too and forward the root domain to it.
            <span className="block text-[11px] leading-relaxed text-foreground/75">
              Uncheck to keep www free for another site.
            </span>
          </span>
        </label>
        <p className="text-[11px] leading-relaxed text-foreground/75">
          A root domain needs an A record; subdomains need a CNAME.
        </p>
        {addMutation.error && <p className="text-xs text-destructive">{(addMutation.error as Error).message}</p>}
      </form>

      <div className="space-y-2">
        <h4 className="text-sm font-medium">Domains on this site</h4>
        {domainsQuery.isLoading ? (
          <div className="h-16 animate-pulse rounded-md border border-border bg-muted" />
        ) : domainsQuery.error ? (
          <p className="text-xs text-destructive">{(domainsQuery.error as Error).message}</p>
        ) : domains.length === 0 ? (
          <p className="text-sm text-muted-foreground">No custom domains yet.</p>
        ) : (
          <ul className="space-y-2">
            {domains.map((domain) => {
              const verified = domain.verificationStatus === 'verified';
              const verifying = verifyMutation.isPending && verifyMutation.variables === domain.id;
              const removing = removeMutation.isPending && removeMutation.variables === domain.id;
              // A verified domain is live: show the domain itself, and keep the
              // DNS details behind Manage.
              const showConfiguration = !verified || managedId === domain.id;
              return (
                <li
                  key={domain.id}
                  className="rounded-md border border-border p-3"
                  data-testid={`domain-${domain.id}`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <Globe className="h-4 w-4 shrink-0 text-muted-foreground" />
                      {verified ? (
                        <a
                          href={`https://${domain.hostname}`}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex min-w-0 items-center gap-1 text-sm font-medium text-foreground underline-offset-4 hover:underline"
                          data-testid={`link-domain-${domain.id}`}
                        >
                          <span className="truncate">{domain.hostname}</span>
                          <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                        </a>
                      ) : (
                        <span className="truncate text-sm font-medium text-foreground">{domain.hostname}</span>
                      )}
                      <Badge
                        className={
                          verified
                            ? 'border-transparent bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                            : 'border-transparent bg-amber-500/15 text-amber-600 dark:text-amber-400'
                        }
                      >
                        {verified ? 'Verified' : domain.verificationStatus || 'Pending'}
                      </Badge>
                    </div>
                    {verified && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-8 gap-1.5"
                        onClick={() => setManagedId(showConfiguration ? null : domain.id)}
                        data-testid={`button-manage-${domain.id}`}
                      >
                        <Settings2 className="h-3.5 w-3.5" />
                        {showConfiguration ? 'Close' : 'Manage'}
                      </Button>
                    )}
                  </div>

                  {showConfiguration && (
                    <>
                      <div className="mt-2 space-y-1 rounded-md bg-muted p-2">
                        {dnsRecords(domain).map((record) => (
                          <div key={record.hostname} className="flex items-start justify-between gap-2">
                            <p className="min-w-0 break-all font-mono text-xs text-foreground">
                              {record.dnsRecord.type}{' '}
                              <span className="text-muted-foreground">{dnsRecordName(record)}</span>{' '}
                              → {dnsRecordValues(record).join(', ')}
                            </p>
                            <button
                              type="button"
                              className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-primary hover:underline"
                              onClick={() => copy(dnsRecordTargets(record))}
                              data-testid={`button-copy-record-${record.hostname}`}
                            >
                              <Copy className="h-3 w-3" />
                              Copy
                            </button>
                          </div>
                        ))}
                        <p className="font-sans text-[11px] leading-relaxed text-foreground/75">
                          {domain.apex
                            ? domain.www
                              ? 'Root: an A record for the bare domain, a CNAME for www.'
                              : 'Root: an A record for the bare domain.'
                            : 'Subdomain: a CNAME to AfuCloud.'}
                        </p>
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-3">
                        {domain.sslStatus && (
                          <span className="text-xs text-muted-foreground">SSL {domain.sslStatus}</span>
                        )}
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-8 gap-1.5"
                          onClick={() => verifyMutation.mutate(domain.id)}
                          disabled={verifying}
                          data-testid={`button-verify-${domain.id}`}
                        >
                          {verifying ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                          {verifying ? 'Checking…' : 'Check status'}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-8 gap-1.5 text-destructive hover:text-destructive"
                          onClick={() => removeMutation.mutate(domain.id)}
                          disabled={removing}
                          data-testid={`button-remove-${domain.id}`}
                        >
                          {removing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                          Remove
                        </Button>
                      </div>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
