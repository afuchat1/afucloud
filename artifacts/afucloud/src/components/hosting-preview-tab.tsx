import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { ExternalLink, Monitor, RotateCw, Smartphone } from 'lucide-react';

type Props = {
  siteUrl: string | null;
  deploymentUrl: string | null;
  status: string | null;
  onDeploy: () => void;
  deploying: boolean;
};

export function HostingPreviewTab({ siteUrl, deploymentUrl, status, onDeploy, deploying }: Props) {
  const url = siteUrl ?? deploymentUrl;
  const [device, setDevice] = useState<'desktop' | 'mobile'>('desktop');
  const [reloadKey, setReloadKey] = useState(0);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    setLoaded(false);
  }, [url, reloadKey]);

  if (!url) {
    return (
      <div className="space-y-3 rounded-lg border border-dashed border-border p-6 text-center">
        <p className="text-sm font-medium text-foreground">No live site yet</p>
        <p className="text-sm text-muted-foreground">
          The preview appears here as soon as a deployment finishes.
        </p>
        <Button size="sm" onClick={onDeploy} disabled={deploying} data-testid="button-preview-deploy">
          {deploying ? 'Queueing…' : 'Deploy now'}
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-1 rounded-md border border-border p-0.5">
          <Button
            size="sm"
            variant={device === 'desktop' ? 'secondary' : 'ghost'}
            className="h-7 gap-1.5 px-2"
            onClick={() => setDevice('desktop')}
            data-testid="button-preview-desktop"
          >
            <Monitor className="h-3.5 w-3.5" />
            Desktop
          </Button>
          <Button
            size="sm"
            variant={device === 'mobile' ? 'secondary' : 'ghost'}
            className="h-7 gap-1.5 px-2"
            onClick={() => setDevice('mobile')}
            data-testid="button-preview-mobile"
          >
            <Smartphone className="h-3.5 w-3.5" />
            Mobile
          </Button>
        </div>
        <Button
          size="sm"
          variant="outline"
          className="h-8 gap-1.5"
          onClick={() => setReloadKey((value) => value + 1)}
          data-testid="button-preview-reload"
        >
          <RotateCw className="h-3.5 w-3.5" />
          Reload
        </Button>
        <Button size="sm" variant="outline" className="h-8 gap-1.5" asChild>
          <a href={url} target="_blank" rel="noreferrer" data-testid="link-preview-open">
            Open in new tab
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
        </Button>
      </div>

      {status && status !== 'ready' && status !== 'success' && (
        <p className="text-xs text-muted-foreground">
          Showing the last successful build while this deployment is {status}.
        </p>
      )}

      <div className="relative flex justify-center overflow-hidden rounded-md border border-border bg-muted/30">
        <div
          className={`relative w-full ${device === 'mobile' ? 'max-w-[390px]' : ''}`}
          style={{ height: 'min(60vh, 480px)' }}
        >
          {!loaded && (
            <div className="absolute inset-0 flex items-center justify-center bg-muted/40 text-sm text-muted-foreground">
              Loading preview…
            </div>
          )}
          <iframe
            key={`${url}-${reloadKey}`}
            src={url}
            title="Site preview"
            className="h-full w-full bg-white"
            onLoad={() => setLoaded(true)}
            data-testid="site-preview-frame"
          />
        </div>
      </div>
      <p className="truncate text-xs text-muted-foreground">{url}</p>
    </div>
  );
}
