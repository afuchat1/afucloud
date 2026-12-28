import { useState } from 'react';
import { Link, useLocation } from '@/lib/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { clearAuthTokens, dashboardSessionRequest, prepareDashboardCsrf, type DashboardUser } from '@/lib/auth-session';
import { useToast } from '@/hooks/use-toast';
import { cn } from '@/lib/utils';
import { AfuCloudLogo } from '@/components/afucloud-logo';
import { useDomainCart } from '@/components/domain-cart-context';
import { formatMoney } from '@/lib/domain-cart';
import { SidebarSearch, SidebarSearchResults } from '@/components/sidebar-search';
import { ThemeToggle } from '@/components/theme-toggle';
import {
  Activity,
  BarChart3,
  BookOpen,
  FolderOpen,
  Globe2,
  HardDrive,
  Key,
  LayoutDashboard,
  LogOut,
  Map,
  Rocket,
  Settings,
  ShoppingCart,
  X,
  type LucideIcon,
} from 'lucide-react';

type NavigationItem = { name: string; href: string; icon: LucideIcon };

type NavigationSection = { label: string; items: NavigationItem[] };

/**
 * One entry per product category. Sub-routes (a project's API keys, DNS records,
 * domain orders) are reached from inside their category page instead of being
 * listed separately here, so the whole sidebar fits without expanding anything.
 */
const navigationSections: NavigationSection[] = [
  {
    label: 'Overview',
    items: [{ name: 'Dashboard', href: '/dashboard', icon: LayoutDashboard }],
  },
  {
    label: 'Products',
    items: [
      { name: 'Image delivery', href: '/projects', icon: FolderOpen },
      { name: 'Object storage', href: '/storage', icon: HardDrive },
      { name: 'Domains', href: '/domains', icon: Globe2 },
    ],
  },
  {
    label: 'Platform',
    items: [
      { name: 'Hosting', href: '/hosting', icon: Rocket },
      { name: 'Analytics', href: '/analytics', icon: BarChart3 },
      { name: 'Activity', href: '/activity', icon: Activity },
    ],
  },
  {
    label: 'Developer',
    items: [{ name: 'API tokens', href: '/tokens', icon: Key }],
  },
  {
    label: 'Resources',
    items: [
      { name: 'Roadmap', href: '/roadmap', icon: Map },
      { name: 'Docs', href: '/docs', icon: BookOpen },
    ],
  },
  {
    label: 'Account',
    items: [{ name: 'Settings', href: '/settings', icon: Settings }],
  },
];

interface SidebarProps {
  /** Mobile only — whether the drawer is open */
  open?: boolean;
  /** Mobile only — called when the user closes the drawer */
  onClose?: () => void;
}

function SidebarContent({ onClose, showLogo = true }: { onClose?: () => void; showLogo?: boolean }) {
  const [location, setLocation] = useLocation();
  const [searchQuery, setSearchQuery] = useState('');
  const searching = searchQuery.trim().length > 0;
  const cart = useDomainCart();
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const { data: user } = useQuery({
    queryKey: ['dashboard-session', 'me'],
    queryFn: () => dashboardSessionRequest<DashboardUser>('me'),
    retry: false,
  });

  const logoutMutation = useMutation({
    mutationFn: () => dashboardSessionRequest('logout', { method: 'POST' }),
    onSuccess: () => {
      clearAuthTokens();
      void prepareDashboardCsrf();
      queryClient.clear();
      setLocation('/login');
      onClose?.();
    },
    onError: (error: Error) => {
      toast({
        title: 'Could not sign out',
        description: error.message,
        variant: 'destructive',
      });
    },
  });

  const handleNavClick = () => {
    // Close drawer on mobile after navigating
    onClose?.();
  };

  const isActive = (href: string) => location === href || location.startsWith(`${href}/`);

  const renderNavItem = (item: NavigationItem) => {
    const active = isActive(item.href);
    return (
      <Link
        key={item.name}
        href={item.href}
        onClick={handleNavClick}
        aria-current={active ? 'page' : undefined}
        className={cn(
          'group relative flex h-9 min-w-0 items-center gap-2.5 rounded-md px-2.5 text-[13px] font-medium transition-colors',
          active
            ? 'bg-sidebar-accent text-sidebar-accent-foreground'
            : 'text-sidebar-foreground/80 hover:bg-sidebar-accent/50 hover:text-sidebar-foreground',
        )}
      >
        <span
          className={cn(
            'absolute left-0 top-1/2 h-4 w-[2px] -translate-y-1/2 rounded-full transition-opacity',
            active ? 'bg-primary opacity-100' : 'opacity-0',
          )}
          aria-hidden="true"
        />
        <item.icon
          className={cn('h-4 w-4 shrink-0', active ? 'text-primary' : 'text-sidebar-foreground/70 group-hover:text-sidebar-foreground')}
          strokeWidth={active ? 2.1 : 1.8}
        />
        <span className="truncate">{item.name}</span>
      </Link>
    );
  };

  return (
    <div className="flex h-full flex-col">
      {/* Logo */}
      <div className={cn('flex h-14 shrink-0 items-center border-b border-sidebar-border px-4', showLogo ? 'justify-between' : 'justify-end')}>
        {showLogo && (
          <Link href="/dashboard" onClick={handleNavClick} className="flex items-center gap-2.5">
            <AfuCloudLogo className="h-7 w-7" />
            <span className="text-[15px] font-semibold tracking-tight text-sidebar-foreground">
              AfuCloud
            </span>
          </Link>
        )}
        {onClose && (
          <button
            onClick={onClose}
            className="rounded-md p-1 text-sidebar-foreground/75 transition-colors hover:text-sidebar-foreground lg:hidden"
            aria-label="Close menu"
          >
            <X className="h-5 w-5" />
          </button>
        )}
      </div>

      {/* Search */}
      <div className="shrink-0 px-3 pb-1 pt-3">
        <SidebarSearch value={searchQuery} onChange={setSearchQuery} onNavigate={handleNavClick} />
      </div>

      {/* Navigation — every destination is visible, nothing to expand */}
      <nav aria-label="Main navigation" className="min-h-0 flex-1 overflow-y-auto px-3 pb-3 pt-1">
        {searching ? (
          <div className="pt-2">
            <SidebarSearchResults query={searchQuery} onNavigate={handleNavClick} />
          </div>
        ) : (
          <div className="space-y-3 pt-2">
            {navigationSections.map((section) => (
              <section key={section.label}>
                <p className="mb-1 px-2.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-sidebar-foreground/55">
                  {section.label}
                </p>
                <div className="space-y-0.5">{section.items.map((item) => renderNavItem(item))}</div>
              </section>
            ))}
          </div>
        )}
      </nav>

      {/* Active cart — stays reachable from every page until it is emptied */}
      {cart.count > 0 && (
        <div className="shrink-0 px-2 pb-1">
          <button
            type="button"
            onClick={() => {
              onClose?.();
              cart.setOpen(true);
            }}
            data-testid="button-sidebar-domain-cart"
            aria-label={`Open cart, ${cart.count} domain${cart.count === 1 ? '' : 's'}, ${formatMoney(cart.total, 'USD')}`}
            className="flex h-9 w-full min-w-0 items-center gap-2.5 rounded-md px-2.5 text-[13px] font-medium text-sidebar-foreground/80 transition-colors hover:bg-sidebar-accent/50 hover:text-sidebar-foreground"
          >
            <ShoppingCart className="h-4 w-4 shrink-0" strokeWidth={1.8} />
            <span className="truncate">Domain cart</span>
            <span className="ml-auto flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-primary/15 px-1.5 text-[11px] font-semibold text-primary">
              {cart.count}
            </span>
            <span className="shrink-0 text-[11px] text-sidebar-foreground/70">
              {formatMoney(cart.total, 'USD')}
            </span>
          </button>
        </div>
      )}

      {/* Account footer */}
      <div className="shrink-0 border-t border-sidebar-border p-2">
        <div className="flex items-center gap-2.5 rounded-md px-1.5 py-1.5">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary text-[11px] font-semibold text-primary-foreground">
            {user?.name?.[0]?.toUpperCase() ?? 'U'}
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs font-medium text-sidebar-foreground">
              {user?.name ?? 'Loading…'}
            </p>
            <p className="truncate text-[11px] text-sidebar-foreground/70">
              {user?.email ?? ''}
            </p>
          </div>
          <ThemeToggle />
          <button
            type="button"
            onClick={() => logoutMutation.mutate()}
            disabled={logoutMutation.isPending}
            className="flex shrink-0 items-center justify-center rounded-md p-1.5 text-sidebar-foreground/70 transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground disabled:opacity-50"
            title="Sign out"
            aria-label="Sign out"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );
}

export function Sidebar({ open = false, onClose }: SidebarProps) {
  return (
    <>
      {/* ── Desktop sidebar (always visible ≥ lg) ── */}
      <aside className="fixed left-0 top-0 z-40 hidden h-screen w-60 flex-col border-r border-sidebar-border/80 bg-sidebar/80 backdrop-blur-xl lg:flex">
        <SidebarContent />
      </aside>

      {/* ── Mobile drawer overlay ── */}
      <div
        className={cn(
          'fixed inset-0 z-40 bg-black/40 backdrop-blur-sm transition-opacity duration-200 lg:hidden',
          open ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0',
        )}
        onClick={onClose}
        aria-hidden="true"
      />
      <aside
        className={cn(
          'fixed left-0 top-0 z-50 h-screen w-64 border-r border-sidebar-border/80 bg-sidebar/90 backdrop-blur-xl transition-transform duration-250 ease-in-out lg:hidden',
          open ? 'translate-x-0' : '-translate-x-full',
        )}
      >
        <SidebarContent onClose={onClose} showLogo={false} />
      </aside>
    </>
  );
}
