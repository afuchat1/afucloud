import { useEffect, useState } from 'react';
import { Monitor, Moon, Sun } from 'lucide-react';
import { useTheme } from 'next-themes';
import { cn } from '@/lib/utils';

const ORDER = ['system', 'light', 'dark'] as const;
type ThemeChoice = (typeof ORDER)[number];

const LABELS: Record<ThemeChoice, string> = {
  system: 'System theme',
  light: 'Light theme',
  dark: 'Dark theme',
};

/**
 * Cycles the dashboard through system, light and dark themes. Every page reads
 * the same theme, so switching here changes all of them at once.
 */
export function ThemeToggle({ className }: { className?: string }) {
  const { theme, setTheme } = useTheme();
  // The stored theme is only known in the browser, so render the neutral icon first.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  const current = (ORDER.includes(theme as ThemeChoice) ? theme : 'system') as ThemeChoice;
  const next = ORDER[(ORDER.indexOf(current) + 1) % ORDER.length];
  const label = `Theme: ${LABELS[current]}. Switch to ${LABELS[next].toLowerCase()}`;
  const Icon = current === 'light' ? Sun : current === 'dark' ? Moon : Monitor;

  return (
    <button
      type="button"
      onClick={() => setTheme(next)}
      className={cn(
        'flex shrink-0 items-center justify-center rounded-md p-1.5 text-sidebar-foreground/70 transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground',
        className,
      )}
      title={label}
      aria-label={label}
      data-testid="button-theme-toggle"
      data-theme-choice={mounted ? current : undefined}
    >
      <Icon className="h-4 w-4" />
    </button>
  );
}
