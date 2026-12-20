import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import { Loader2, Send, Sparkles } from 'lucide-react';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { askCopilot, type CopilotAction, type CopilotMessage, type CopilotModel } from '@/lib/ai-client';
import { CopilotRichText } from '@/components/copilot-rich-text';
import { CopilotModelPicker } from '@/components/copilot-model-picker';
import { CopilotActionCard } from '@/components/copilot-action-card';

const SUGGESTIONS = [
  'What can I do with my current plan?',
  'Create a project called My Blog',
  'Create an API key for my project',
];

type ChatTurn = CopilotMessage & { action?: CopilotAction | null };

/**
 * The dashboard Copilot: a slide-over that answers questions about this
 * account and can act on it — create projects, storage containers and API
 * keys. The API builds the account snapshot server-side, so the browser never
 * sends project or plan data to the model itself.
 */
export function AiCopilot() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<ChatTurn[]>([]);
  const [input, setInput] = useState('');
  const [model, setModel] = useState<CopilotModel>('auto');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [messages.length, pending, open]);

  async function send(text: string) {
    const content = text.trim();
    if (!content || pending) return;
    const next: ChatTurn[] = [...messages, { role: 'user', content }];
    setMessages(next);
    setInput('');
    setError(null);
    setPending(true);
    try {
      const { reply, action } = await askCopilot(
        next.map(({ role, content: body }) => ({ role, content: body })),
        router.pathname,
        model,
      );
      setMessages([...next, { role: 'assistant', content: reply, action }]);
    } catch (sendError) {
      setError((sendError as Error).message);
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      {/* The wrapper owns the fixed position: the button's elevation utility
          forces `position: relative`, which would stretch it as a flex item. */}
      <div className="fixed bottom-5 right-5 z-40">
        <Button
          onClick={() => setOpen(true)}
          className="gap-2 shadow-lg"
          aria-label="Open AfuCloud Copilot"
          data-testid="button-ai-copilot"
        >
          <Sparkles className="h-4 w-4" />
          <span className="hidden sm:inline">Ask Copilot</span>
        </Button>
      </div>

      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 sm:max-w-md">
          <SheetHeader className="border-b border-border px-5 py-4 text-left">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <SheetTitle className="flex items-center gap-2 text-base">
                  <Sparkles className="h-4 w-4 text-primary" />
                  AfuCloud Copilot
                </SheetTitle>
                <SheetDescription className="text-xs">
                  Uses your account, creates projects, containers and API keys, and signs out devices.
                </SheetDescription>
              </div>
              <CopilotModelPicker value={model} onChange={setModel} />
            </div>
          </SheetHeader>

          <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4" data-testid="ai-copilot-messages">
            {messages.length === 0 ? (
              <div className="space-y-3">
                <p className="text-sm text-muted-foreground">
                  Ask about your projects, deployments, limits or what to build next — or ask it to create
                  something for you.
                </p>
                <div className="flex flex-col gap-2">
                  {SUGGESTIONS.map((suggestion) => (
                    <button
                      key={suggestion}
                      type="button"
                      onClick={() => send(suggestion)}
                      className="rounded-md border border-border bg-card px-3 py-2 text-left text-sm transition-colors hover:bg-accent/50"
                      data-testid="ai-copilot-suggestion"
                    >
                      {suggestion}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              messages.map((message, index) => (
                <div
                  key={`${message.role}-${index}`}
                  className={`max-w-[92%] rounded-lg px-3 py-2 text-sm ${
                    message.role === 'user'
                      ? 'ml-auto bg-primary text-primary-foreground'
                      : 'bg-muted text-foreground'
                  }`}
                  data-testid={`ai-copilot-message-${message.role}`}
                >
                  {message.role === 'assistant' ? (
                    <>
                      <CopilotRichText content={message.content} onNavigate={() => setOpen(false)} />
                      {message.action && (
                        <CopilotActionCard action={message.action} onNavigate={() => setOpen(false)} />
                      )}
                    </>
                  ) : (
                    <p className="whitespace-pre-wrap break-words">{message.content}</p>
                  )}
                </div>
              ))
            )}
            {pending && (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" />
                Thinking…
              </div>
            )}
            {error && <p className="text-sm text-destructive">{error}</p>}
            <div ref={endRef} />
          </div>

          <form
            onSubmit={(event) => {
              event.preventDefault();
              void send(input);
            }}
            className="border-t border-border px-5 py-4"
          >
            <Textarea
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault();
                  void send(input);
                }
              }}
              rows={2}
              placeholder="Ask the Copilot…"
              className="resize-none"
              data-testid="ai-copilot-input"
            />
            <div className="mt-2 flex items-center justify-between gap-2">
              <span className="text-[11px] text-muted-foreground">Enter to send · Shift+Enter for a new line</span>
              <Button type="submit" size="sm" className="gap-1.5" disabled={pending || !input.trim()} data-testid="ai-copilot-send">
                <Send className="h-3.5 w-3.5" />
                Send
              </Button>
            </div>
          </form>
        </SheetContent>
      </Sheet>
    </>
  );
}
