import { useState } from 'react';
import Link from 'next/link';
import { Check, Copy } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useToast } from '@/hooks/use-toast';
import type { CopilotAction } from '@/lib/ai-client';

/**
 * The outcome of an action the Copilot took: what it created, plus the new
 * API key when there is one. The key arrives once and is shown only here.
 */
export function CopilotActionCard({
  action,
  onNavigate,
}: {
  action: CopilotAction;
  onNavigate?: () => void;
}) {
  const { toast } = useToast();
  const [copied, setCopied] = useState(false);
  const page = typeof action.data?.page === 'string' ? action.data.page : null;

  async function copy() {
    if (!action.secret) return;
    try {
      await navigator.clipboard.writeText(action.secret);
      setCopied(true);
      toast({ title: 'Copied', description: 'API key copied to clipboard' });
    } catch {
      toast({
        title: 'Copy failed',
        description: 'Select the key and copy it manually.',
        variant: 'destructive',
      });
    }
  }

  return (
    <div
      className="mt-2 space-y-2 rounded-md border border-primary/30 bg-primary/5 p-2.5 text-xs"
      data-testid="ai-copilot-action"
    >
      <p className="font-medium text-foreground">{action.summary}</p>

      {action.secret && (
        <div className="space-y-1">
          <p className="text-muted-foreground">Copy this key now — it is shown only once.</p>
          <div className="flex items-center gap-1.5">
            <code className="min-w-0 flex-1 truncate rounded bg-background px-2 py-1 font-mono text-[11px]">
              {action.secret}
            </code>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 shrink-0 gap-1 px-2"
              onClick={copy}
              data-testid="ai-copilot-copy-key"
            >
              {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
              {copied ? 'Copied' : 'Copy'}
            </Button>
          </div>
        </div>
      )}

      {page && (
        <Link
          href={page}
          onClick={onNavigate}
          className="inline-block font-medium text-primary underline underline-offset-2"
          data-testid="ai-copilot-action-link"
        >
          Open page
        </Link>
      )}
    </div>
  );
}
