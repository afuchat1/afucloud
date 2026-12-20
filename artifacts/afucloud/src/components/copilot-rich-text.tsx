import { Fragment, type ReactNode } from 'react';
import Link from 'next/link';

/**
 * Dashboard pages the Copilot may point at, keyed by route. A route the model
 * writes (for example "/hosting") is rendered as its page name and navigates
 * there, so the answer stays readable instead of showing bare paths.
 */
const ROUTE_LABELS: Record<string, string> = {
  '/dashboard': 'Dashboard',
  '/projects': 'Image delivery',
  '/storage': 'Object storage',
  '/domains': 'Custom domains',
  '/analytics': 'Analytics',
  '/activity': 'Activity',
  '/hosting': 'Hosting',
  '/tokens': 'API tokens',
  '/roadmap': 'Roadmap',
  '/docs': 'Docs',
  '/settings': 'Settings',
  '/branding': 'Branding',
};

const ROUTE_PATHS = Object.keys(ROUTE_LABELS).map((route) => route.replace('/', '\\/'));

const INLINE_TOKEN = new RegExp(
  `(\\*\\*[^*]+\\*\\*|\`[^\`]+\`|(?<![\\w/.:])(?:${ROUTE_PATHS.join('|')})(?![\\w-]))`,
  'g',
);

/** "/activity/" and "/activity" name the same page. */
function routeLabel(value: string): string | undefined {
  const route = value.trim().replace(/\/+$/, '') || '/';
  return ROUTE_LABELS[route];
}

function Inline({ text, onNavigate }: { text: string; onNavigate?: () => void }) {
  const parts = text.split(INLINE_TOKEN);
  return (
    <>
      {parts.map((part, index) => {
        if (!part) return null;
        if (part.startsWith('**') && part.endsWith('**')) {
          return (
            <strong key={index} className="font-semibold">
              {part.slice(2, -2)}
            </strong>
          );
        }
        if (part.startsWith('`') && part.endsWith('`')) {
          const inner = part.slice(1, -1);
          const codeLabel = routeLabel(inner);
          if (codeLabel) {
            return (
              <Link
                key={index}
                href={inner.trim()}
                onClick={onNavigate}
                className="font-medium text-primary underline decoration-primary/40 underline-offset-2 transition-colors hover:decoration-primary"
              >
                {codeLabel}
              </Link>
            );
          }
          return (
            <code key={index} className="rounded bg-background/70 px-1 py-0.5 font-mono text-[0.85em]">
              {inner}
            </code>
          );
        }
        const label = routeLabel(part);
        if (label) {
          return (
            <Link
              key={index}
              href={part}
              onClick={onNavigate}
              className="font-medium text-primary underline decoration-primary/40 underline-offset-2 transition-colors hover:decoration-primary"
            >
              {label}
            </Link>
          );
        }
        return <Fragment key={index}>{part}</Fragment>;
      })}
    </>
  );
}

/**
 * Renders one Copilot answer as light rich text: paragraphs, bullet lists,
 * bold, inline code and clickable dashboard routes.
 */
export function CopilotRichText({ content, onNavigate }: { content: string; onNavigate?: () => void }) {
  const blocks: ReactNode[] = [];
  let bullets: string[] = [];

  const flushBullets = () => {
    if (bullets.length === 0) return;
    blocks.push(
      <ul key={`list-${blocks.length}`} className="list-disc space-y-1 pl-4 marker:text-primary/70">
        {bullets.map((item, index) => (
          <li key={index}>
            <Inline text={item} onNavigate={onNavigate} />
          </li>
        ))}
      </ul>,
    );
    bullets = [];
  };

  content.split('\n').forEach((raw, index) => {
    const line = raw.trim();
    const bullet = line.match(/^[-*]\s+(.*)$/) ?? line.match(/^\d+[.)]\s+(.*)$/);
    if (bullet) {
      bullets.push(bullet[1]);
      return;
    }
    flushBullets();
    if (!line) {
      if (blocks.length > 0) blocks.push(<div key={`gap-${index}`} className="h-1" />);
      return;
    }
    blocks.push(
      <p key={`p-${index}`}>
        <Inline text={line} onNavigate={onNavigate} />
      </p>,
    );
  });
  flushBullets();

  return <div className="space-y-1.5">{blocks}</div>;
}
