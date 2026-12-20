import { useState } from 'react';
import { Camera, Check, ImageOff, Star, Tag } from 'lucide-react';
import { formatBytes, formatDate } from '@/lib/utils';
import { cn } from '@/lib/utils';
import { resolveImageUrl } from '@/lib/api-base';
import type { Image } from '@workspace/api-client-react';

type ImageGridCardProps = {
  image: Image;
  index: number;
  bulkMode: boolean;
  selected: boolean;
  onSelect: (id: string) => void;
  onOpen: (image: Image) => void;
};

/**
 * One image in the grouped gallery. A file that fails to render is shown as a
 * neutral placeholder instead of a broken image, so the grid never breaks.
 */
export function ImageGridCard({ image, index, bulkMode, selected, onSelect, onOpen }: ImageGridCardProps) {
  const [failed, setFailed] = useState(false);
  const source = resolveImageUrl(image.publicUrl || image.url);

  return (
    <button
      type="button"
      onClick={() => (bulkMode ? onSelect(image.id) : onOpen(image))}
      className={cn(
        'group relative flex flex-col overflow-hidden rounded-xl border bg-card text-left transition-colors',
        bulkMode && selected ? 'border-primary ring-2 ring-primary/20' : 'border-card-border hover:border-border',
      )}
      style={{ animationDelay: `${index * 20}ms` }}
    >
      <div className="relative aspect-[4/3] w-full overflow-hidden bg-muted">
        {failed ? (
          <div className="flex h-full w-full flex-col items-center justify-center gap-2 text-muted-foreground">
            <ImageOff className="h-6 w-6" strokeWidth={1.5} />
            <span className="text-sm">Preview unavailable</span>
          </div>
        ) : (
          <img
            src={source}
            alt={image.name}
            loading="lazy"
            onError={() => setFailed(true)}
            className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
          />
        )}
        {bulkMode && (
          <div className="absolute left-2.5 top-2.5">
            <div
              className={cn(
                'flex h-5 w-5 items-center justify-center rounded border-2 shadow-sm transition-colors',
                selected ? 'border-primary bg-primary' : 'border-white/90 bg-white/90',
              )}
            >
              {selected && <Check className="h-3 w-3 text-white" />}
            </div>
          </div>
        )}
        {image.favorite && !bulkMode && (
          <div className="absolute right-2.5 top-2.5">
            <Star className="h-4 w-4 fill-yellow-400 text-yellow-400 drop-shadow" />
          </div>
        )}
        {(image.tags ?? []).length > 0 && !bulkMode && (
          <div className="absolute left-2.5 top-2.5 opacity-0 transition-opacity group-hover:opacity-100">
            <span className="flex items-center gap-1 rounded bg-black/55 px-1.5 py-0.5 text-xs text-white">
              <Tag className="h-3 w-3" />
              {(image.tags ?? []).length}
            </span>
          </div>
        )}
      </div>

      <div className="space-y-1.5 px-3.5 py-3">
        <p className="truncate text-sm font-medium text-foreground">{image.name}</p>
        <div className="flex items-center justify-between gap-2 text-sm text-muted-foreground">
          <span className="truncate">{formatDate(image.takenAt || image.createdAt)}</span>
          <span className="shrink-0">{formatBytes(image.size)}</span>
        </div>
        {image.origin && (
          <p className="flex items-center gap-1.5 truncate text-sm text-muted-foreground">
            <Camera className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{image.origin}</span>
          </p>
        )}
      </div>
    </button>
  );
}
