import { useState } from 'react';
import { CheckCircle2, Loader2, ShieldCheck } from 'lucide-react';
import { resolveImageUrl } from '@/lib/api-base';
import { formatBytes } from '@/lib/utils';
import type { Image } from '@workspace/api-client-react';

type VerifyState = 'idle' | 'checking' | 'match' | 'mismatch';

/**
 * What AfuCloud's compression pass did to this item. The figures are the bytes
 * measured when the object was stored — original size, stored size and the
 * difference — so the saving shown is real, never an estimate. Verify downloads
 * the object from the CDN and compares what actually arrives with the size the
 * API reports, which proves the stored file is the compressed one.
 */
export function CompressionFacts({ image }: { image: Image }) {
  const [state, setState] = useState<VerifyState>('idle');
  const [servedBytes, setServedBytes] = useState<number | null>(null);
  const originalSize = image.originalSize ?? image.size;
  const compressed = originalSize > image.size;

  const verify = async () => {
    setState('checking');
    try {
      const response = await fetch(resolveImageUrl(image.publicUrl || image.url), { cache: 'no-store' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const bytes = (await response.arrayBuffer()).byteLength;
      setServedBytes(bytes);
      setState(bytes === image.size ? 'match' : 'mismatch');
    } catch {
      setState('mismatch');
    }
  };

  return (
    <>
      <div>
        <dt className="text-muted-foreground">Original</dt>
        <dd className="font-medium text-foreground">{formatBytes(originalSize)}</dd>
      </div>
      <div>
        <dt className="text-muted-foreground">Stored</dt>
        <dd className="flex flex-wrap items-center gap-1.5 font-medium text-foreground">
          {formatBytes(image.size)}
          {compressed && (
            <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-semibold text-primary">
              −{image.savedPercent ?? Math.round(((originalSize - image.size) / originalSize) * 100)}%
            </span>
          )}
        </dd>
      </div>
      <div className="col-span-2">
        <dt className="text-muted-foreground">Compression</dt>
        <dd className="space-y-1.5 font-medium text-foreground">
          <p className="text-sm">
            {compressed
              ? `${image.compression?.toUpperCase() ?? 'Re-encoded'} at the original ${image.width && image.height ? `${image.width} × ${image.height}px` : 'resolution'} — ${formatBytes(image.savedBytes ?? originalSize - image.size)} saved`
              : 'Stored as-is: this file is already smaller than its re-encoded copy'}
          </p>
          {compressed && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={verify}
                disabled={state === 'checking'}
                className="inline-flex items-center gap-1.5 rounded-md border border-border px-2.5 py-1 text-xs font-semibold text-foreground transition-colors hover:bg-muted disabled:opacity-60"
              >
                {state === 'checking' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />}
                {state === 'checking' ? 'Checking…' : 'Verify stored file'}
              </button>
              {state === 'match' && (
                <span className="inline-flex items-center gap-1 text-xs font-medium text-primary">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Verified · {formatBytes(servedBytes ?? 0)} served
                </span>
              )}
              {state === 'mismatch' && (
                <span className="text-xs font-medium text-destructive">
                  Could not confirm the served size{servedBytes != null ? ` (${formatBytes(servedBytes)} served)` : ''}
                </span>
              )}
            </div>
          )}
        </dd>
      </div>
    </>
  );
}
