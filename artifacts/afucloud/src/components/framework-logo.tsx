import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/**
 * The framework a site builds with, shown with its own brand mark. A detected
 * framework is a fact about the repository, so the badge carries the real logo
 * and the framework's name rather than a generic icon.
 */
export const frameworkLabels: Record<string, string> = {
  auto: 'Detect automatically',
  static: 'Static site (no build)',
  vite: 'Vite',
  react: 'React',
  vue: 'Vue',
  angular: 'Angular',
  nextjs: 'Next.js',
  'tanstack-start': 'TanStack Start',
};

export const frameworkLabel = (value: string | null | undefined) =>
  (value ? frameworkLabels[value] : undefined) ?? value ?? 'Static site';

/** A generic mark for a build that has no brand of its own. */
const genericMark = (
  <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <rect x="3.2" y="4.2" width="17.6" height="15.6" rx="3" stroke="currentColor" strokeWidth="1.7" />
    <path d="M3.2 9h17.6" stroke="currentColor" strokeWidth="1.7" />
    <circle cx="6.3" cy="6.6" r="0.9" fill="currentColor" />
    <circle cx="9.1" cy="6.6" r="0.9" fill="currentColor" />
  </svg>
);

/** The marks are the frameworks' own logos, drawn inline so they stay crisp. */
const frameworkMarks: Record<string, ReactNode> = {
  nextjs: (
    <svg viewBox="0 0 180 180" aria-hidden="true">
      <circle cx="90" cy="90" r="90" fill="#000000" />
      <path
        fill="#ffffff"
        d="M149.508 157.52 69.142 54H54v71.97h12.114V69.384l73.885 95.053a90.6 90.6 0 0 0 9.509-6.917Z"
      />
      <path fill="#ffffff" d="M115 54h12v72h-12z" />
    </svg>
  ),
  vite: (
    <svg viewBox="0 0 256 257" aria-hidden="true">
      <defs>
        <linearGradient id="afu-vite-a" x1=".7" y1="-.3" x2=".4" y2="1.4">
          <stop offset="0" stopColor="#41D1FF" />
          <stop offset="1" stopColor="#BD34FE" />
        </linearGradient>
        <linearGradient id="afu-vite-b" x1=".3" y1="0" x2=".7" y2="1">
          <stop offset="0" stopColor="#FFEA83" />
          <stop offset="1" stopColor="#FFA800" />
        </linearGradient>
      </defs>
      <path
        fill="url(#afu-vite-a)"
        d="M255.153 37.938 134.897 252.976c-2.483 4.44-8.862 4.466-11.382.048L.875 37.958c-2.746-4.814 1.371-10.646 6.827-9.67l120.385 21.517a6.537 6.537 0 0 0 2.322-.004l117.867-21.483c5.438-.991 9.574 4.796 6.877 9.62Z"
      />
      <path
        fill="url(#afu-vite-b)"
        d="M185.432.063 96.44 17.438a3.2 3.2 0 0 0-2.567 3.09l-5.474 92.602a3.2 3.2 0 0 0 3.931 3.297l24.784-5.716a3.2 3.2 0 0 1 3.86 3.774l-7.361 36.062a3.2 3.2 0 0 0 4.074 3.711l15.303-4.657a3.2 3.2 0 0 1 4.067 3.73l-11.702 56.635c-.687 3.325 3.637 5.503 6.062 2.869l1.337-1.474 72.545-144.729a3.2 3.2 0 0 0-3.512-4.475l-25.478 4.912a3.2 3.2 0 0 1-3.712-3.988l16.626-58.026A3.2 3.2 0 0 0 185.432.063Z"
      />
    </svg>
  ),
  react: (
    <svg viewBox="-11.5 -10.23174 23 20.46348" aria-hidden="true">
      <circle cx="0" cy="0" r="2.05" fill="#61DAFB" />
      <g stroke="#61DAFB" strokeWidth="1" fill="none">
        <ellipse rx="11" ry="4.2" />
        <ellipse rx="11" ry="4.2" transform="rotate(60)" />
        <ellipse rx="11" ry="4.2" transform="rotate(120)" />
      </g>
    </svg>
  ),
  vue: (
    <svg viewBox="0 0 261.76 226.69" aria-hidden="true">
      <path fill="#41B883" d="M161.096.001l-30.225 52.351L100.647.001H-.005l130.877 226.69L261.76.001z" />
      <path fill="#34495E" d="M161.096.001l-30.225 52.351L100.647.001H52.346l78.526 136.01L209.398.001z" />
    </svg>
  ),
  angular: (
    <svg viewBox="0 0 250 250" aria-hidden="true">
      <path fill="#DD0031" d="M125 30 31.9 63.2l14.2 123.1L125 230l78.9-43.7 14.2-123.1z" />
      <path fill="#C3002F" d="M125 30v200l78.9-43.7 14.2-123.1z" />
      <path fill="#FFFFFF" d="M125 52.1 66.8 182.6h21.7l11.7-29.2h49.4l11.7 29.2H183zm17 83.3h-34l17-40.9z" />
    </svg>
  ),
  'tanstack-start': (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="2.5" y="2.5" width="19" height="19" rx="5.5" fill="currentColor" opacity="0.14" />
      <path d="M7 8h10M12 8v9" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" />
    </svg>
  ),
  static: genericMark,
  auto: genericMark,
};

type Props = {
  framework?: string | null;
  className?: string;
};

/**
 * A framework's logo on its own, sized to sit inline with text. It is
 * decorative: the framework's name always sits beside it.
 */
export function FrameworkLogo({ framework, className }: Props) {
  const mark = frameworkMarks[framework ?? 'static'] ?? genericMark;
  return (
    <span
      className={cn('inline-flex h-4 w-4 shrink-0 items-center justify-center [&>svg]:h-full [&>svg]:w-full', className)}
      data-testid="framework-logo"
      data-framework={framework ?? 'static'}
    >
      {mark}
    </span>
  );
}

/** A framework's logo and name together, the way the dashboard names a build. */
export function FrameworkBadge({ framework, className }: Props) {
  return (
    <span className={cn('inline-flex items-center gap-1.5', className)} data-testid="framework-badge">
      <FrameworkLogo framework={framework} />
      <span>{frameworkLabel(framework)}</span>
    </span>
  );
}
