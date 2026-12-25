import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Search } from 'lucide-react';
import { cn } from '@/lib/utils';

export type RepositoryOption = {
  id: string;
  fullName: string;
  name: string;
  private: boolean;
  defaultBranch: string;
  /** GitHub's last push, used to rank the repositories by their latest commit. */
  pushedAt?: string | null;
};

function lastCommitLabel(value?: string | null): string | null {
  if (!value) return null;
  const stamp = Date.parse(value);
  if (Number.isNaN(stamp)) return null;
  const minutes = Math.max(0, Math.round((Date.now() - stamp) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days}d ago`;
  const months = Math.round(days / 30);
  if (months < 12) return `${months}mo ago`;
  return `${Math.round(months / 12)}y ago`;
}

function pushedStamp(repository: RepositoryOption): number {
  const stamp = repository.pushedAt ? Date.parse(repository.pushedAt) : Number.NaN;
  return Number.isNaN(stamp) ? 0 : stamp;
}

type RepositoryPickerProps = {
  repositories: RepositoryOption[];
  value: string;
  onChange: (repository: RepositoryOption) => void;
  loading?: boolean;
  disabled?: boolean;
  emptyLabel?: string;
};

/**
 * Searchable repository chooser. Repositories are ranked by their most recent
 * commit so the one being worked on today sits at the top of the list.
 */
export function RepositoryPicker({
  repositories,
  value,
  onChange,
  loading,
  disabled,
  emptyLabel,
}: RepositoryPickerProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const ranked = useMemo(
    () => [...repositories].sort((left, right) => pushedStamp(right) - pushedStamp(left)),
    [repositories],
  );

  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return ranked;
    return ranked.filter((repository) => repository.fullName.toLowerCase().includes(needle));
  }, [ranked, query]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      close();
      triggerRef.current?.focus();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  function close() {
    setOpen(false);
    setQuery('');
  }

  const selected = repositories.find((repository) => repository.id === value) ?? null;
  const placeholder = loading
    ? 'Loading repositories…'
    : repositories.length === 0
      ? (emptyLabel ?? 'No repositories available')
      : 'Select a repository';

  return (
    <div ref={containerRef}>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled || loading}
        data-testid="select-site-repository"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => (open ? close() : setOpen(true))}
        className={cn(
          'flex h-10 w-full items-center justify-between gap-2 rounded-md border border-input bg-background px-3 text-sm',
          'transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          'disabled:cursor-not-allowed disabled:opacity-60',
          !selected && 'text-muted-foreground',
        )}
      >
        <span className="truncate" data-testid="text-selected-repository">
          {selected ? selected.fullName : placeholder}
        </span>
        <ChevronDown
          className={cn('h-4 w-4 shrink-0 opacity-60 transition-transform', open && 'rotate-180')}
          aria-hidden="true"
        />
      </button>

      {open && (
        <div
          data-testid="repository-picker-panel"
          className="mt-1 overflow-hidden rounded-md border border-border bg-popover text-popover-foreground shadow-sm"
        >
          <div className="flex items-center gap-2 border-b border-border px-3">
            <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <input
              autoFocus
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search repositories"
              aria-label="Search repositories"
              data-testid="input-repository-search"
              className="h-10 w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground"
            />
          </div>
          <div className="max-h-56 overflow-y-auto py-1" role="listbox" aria-label="Repositories by last commit">
            {matches.length === 0 ? (
              <p className="px-3 py-6 text-center text-xs text-muted-foreground" data-testid="text-no-repositories">
                {repositories.length === 0 ? placeholder : `No repositories match “${query.trim()}”`}
              </p>
            ) : (
              matches.map((repository) => {
                const isSelected = repository.id === value;
                const lastCommit = lastCommitLabel(repository.pushedAt);
                return (
                  <button
                    key={repository.id}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onClick={() => {
                      onChange(repository);
                      close();
                    }}
                    data-testid={`option-repository-${repository.id}`}
                    className={cn(
                      'flex w-full items-center gap-2 px-3 py-2 text-left text-sm transition-colors hover:bg-accent',
                      isSelected && 'bg-accent/60',
                    )}
                  >
                    <Check
                      className={cn('h-3.5 w-3.5 shrink-0', isSelected ? 'opacity-100' : 'opacity-0')}
                      aria-hidden="true"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{repository.fullName}</span>
                      <span className="block text-[11px] text-muted-foreground">
                        {repository.private ? 'Private' : 'Public'}
                        {lastCommit ? ` · last commit ${lastCommit}` : ''}
                      </span>
                    </span>
                  </button>
                );
              })
            )}
          </div>
          {repositories.length > 0 && (
            <p className="border-t border-border px-3 py-1.5 text-[10px] uppercase tracking-wide text-muted-foreground">
              Most recent commit first
            </p>
          )}
        </div>
      )}
    </div>
  );
}
