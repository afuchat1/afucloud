import {
  Activity,
  BarChart3,
  BookOpen,
  Building2,
  FolderOpen,
  Globe2,
  HardDrive,
  Key,
  LayoutDashboard,
  Map,
  Rocket,
  Settings,
  type LucideIcon,
} from 'lucide-react';

export type AppNavigationItem = {
  name: string;
  href: string;
  icon: LucideIcon;
  section: string;
  keywords: string[];
};

/**
 * Flat index of every place a signed-in user can navigate to.
 * Powers the sidebar feature search and the mobile header title.
 */
export const appNavigationItems: AppNavigationItem[] = [
  {
    name: 'Dashboard',
    href: '/dashboard',
    icon: LayoutDashboard,
    section: 'Overview',
    keywords: ['home', 'overview', 'usage', 'summary'],
  },
  {
    name: 'Image delivery',
    href: '/projects',
    icon: FolderOpen,
    section: 'AfuCloud products',
    keywords: ['images', 'projects', 'library', 'upload'],
  },
  {
    name: 'Object storage',
    href: '/storage',
    icon: HardDrive,
    section: 'AfuCloud products',
    keywords: ['files', 'containers', 'buckets', 'storage'],
  },
  {
    name: 'Custom domains',
    href: '/domains',
    icon: Globe2,
    section: 'AfuCloud products',
    keywords: ['dns', 'cloudflare', 'zone', 'domain', 'records'],
  },
  {
    name: 'Domain registration',
    href: '/domains/register',
    icon: Globe2,
    section: 'AfuCloud products',
    keywords: ['buy', 'register', 'search domain', 'availability', 'price'],
  },
  {
    name: 'Hosting',
    href: '/hosting',
    icon: Rocket,
    section: 'Platform',
    keywords: ['deploy', 'github', 'sites', 'builds', 'preview', 'publish'],
  },
  {
    name: 'Analytics',
    href: '/analytics',
    icon: BarChart3,
    section: 'Platform',
    keywords: ['traffic', 'stats', 'reports', 'charts'],
  },
  {
    name: 'Activity',
    href: '/activity',
    icon: Activity,
    section: 'Platform',
    keywords: ['events', 'logs', 'audit', 'history'],
  },
  {
    name: 'API tokens',
    href: '/tokens',
    icon: Key,
    section: 'Developer',
    keywords: ['keys', 'personal access token', 'pat', 'credentials'],
  },
  {
    name: 'Roadmap',
    href: '/roadmap',
    icon: Map,
    section: 'Resources',
    keywords: ['plans', 'upcoming', 'releases'],
  },
  {
    name: 'Docs',
    href: '/docs',
    icon: BookOpen,
    section: 'Resources',
    keywords: ['documentation', 'guides', 'api reference', 'help'],
  },
  {
    name: 'Organization',
    href: '/organization',
    icon: Building2,
    section: 'Account',
    keywords: ['team', 'members', 'permissions', 'access', 'roles', 'billing', 'tenant'],
  },
  {
    name: 'Settings',
    href: '/settings',
    icon: Settings,
    section: 'Account',
    keywords: ['profile', 'password', 'preferences', 'security', 'account'],
  },
];

const nestedTitles: Array<{ pattern: RegExp; title: string; parent: string }> = [
  { pattern: /^\/projects\/[^/]+\/api-keys$/, title: 'API keys', parent: '/projects' },
  { pattern: /^\/projects\/[^/]+\/webhooks$/, title: 'Webhooks', parent: '/projects' },
  { pattern: /^\/projects\/[^/]+\/analytics$/, title: 'Project analytics', parent: '/projects' },
  { pattern: /^\/projects\/[^/]+$/, title: 'Image library', parent: '/projects' },
  { pattern: /^\/domains\/[^/]+\/dns$/, title: 'DNS records', parent: '/domains' },
];

export function isTopLevelPath(pathname: string): boolean {
  return appNavigationItems.some((item) => item.href === pathname);
}

/** Page name shown in the mobile header. */
export function appPageTitle(pathname: string): string {
  const exact = appNavigationItems.find((item) => item.href === pathname);
  if (exact) return exact.name;

  const nested = nestedTitles.find((entry) => entry.pattern.test(pathname));
  if (nested) return nested.title;

  const parent = [...appNavigationItems]
    .sort((a, b) => b.href.length - a.href.length)
    .find((item) => pathname.startsWith(`${item.href}/`));
  return parent?.name ?? 'AfuCloud';
}

/** Where the mobile back button lands when there is no browser history to return to. */
export function appParentPath(pathname: string): string {
  const nested = nestedTitles.find((entry) => entry.pattern.test(pathname));
  return nested?.parent ?? '/dashboard';
}

export function searchAppNavigation(query: string): AppNavigationItem[] {
  const term = query.trim().toLowerCase();
  if (!term) return [];
  return appNavigationItems.filter((item) =>
    [item.name, item.section, ...item.keywords].join(' ').toLowerCase().includes(term),
  );
}
