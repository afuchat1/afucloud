import { Link, useLocation } from '@/lib/navigation';
import { cn } from '@/lib/utils';
import { searchAppNavigation } from '@/lib/app-navigation';
import { Search, X } from 'lucide-react';

export function SidebarSearch({
  value,
  onChange,
  onNavigate,
}: {
  value: string;
  onChange: (value: string) => void;
  onNavigate?: () => void;
}) {
  const [, navigate] = useLocation();

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      onChange('');
      return;
    }
    if (event.key === 'Enter') {
      const [first] = searchAppNavigation(value);
      if (first) {
        event.preventDefault();
        onChange('');
        onNavigate?.();
        navigate(first.href);
      }
    }
  };

  return (
    <div className="relative">
      <Search
        className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-sidebar-foreground/40"
        aria-hidden="true"
      />
      <input
        type="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={handleKeyDown}
        placeholder="Search features"
        aria-label="Search features"
        data-testid="input-sidebar-search"
        className="h-9 w-full rounded-lg border border-sidebar-border bg-sidebar-accent/40 pl-8 pr-8 text-[13px] text-sidebar-foreground placeholder:text-sidebar-foreground/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring [&::-webkit-search-cancel-button]:hidden"
      />
      {value && (
        <button
          type="button"
          onClick={() => onChange('')}
          aria-label="Clear search"
          className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-sidebar-foreground/65 hover:text-sidebar-foreground transition-colors"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}

export function SidebarSearchResults({
  query,
  onNavigate,
}: {
  query: string;
  onNavigate?: () => void;
}) {
  const [location] = useLocation();
  const matches = searchAppNavigation(query);

  if (matches.length === 0) {
    return (
      <p
        data-testid="text-sidebar-search-empty"
        className="px-3 py-2 text-[13px] text-sidebar-foreground/75"
      >
        No features match “{query.trim()}”.
      </p>
    );
  }

  return (
    <div className="space-y-0.5" role="list" data-testid="list-sidebar-search-results">
      {matches.map((item) => {
        const active = location === item.href || location.startsWith(`${item.href}/`);
        return (
          <Link
            key={item.href}
            href={item.href}
            role="listitem"
            onClick={onNavigate}
            aria-current={active ? 'page' : undefined}
            data-testid={`link-sidebar-search-${item.href}`}
            className={cn(
              'group flex min-h-10 items-center gap-3 rounded-lg px-3 text-[13px] font-medium transition-colors',
              active
                ? 'bg-sidebar-accent text-sidebar-accent-foreground'
                : 'text-sidebar-foreground/70 hover:bg-sidebar-accent/55 hover:text-sidebar-foreground',
            )}
          >
            <item.icon className="h-4 w-4 shrink-0 opacity-70 group-hover:opacity-100" strokeWidth={1.9} />
            <span className="min-w-0 flex-1 truncate">{item.name}</span>
            <span className="shrink-0 text-[10px] font-semibold uppercase tracking-[0.1em] text-sidebar-foreground/35">
              {item.section}
            </span>
          </Link>
        );
      })}
    </div>
  );
}
