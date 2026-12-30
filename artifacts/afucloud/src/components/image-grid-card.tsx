import { Check, Star } from 'lucide-react';
import { formatDate } from '@/lib/utils';
import { cn } from '@/lib/utils';
import { MediaTilePreview } from '@/components/media-preview';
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
 * One item in the grouped gallery: image, video, audio or any other file. An
 * image that fails to render is shown as a neutral placeholder instead of a
 * broken image, so the grid never breaks.
 */
export function ImageGridCard({ image, index, bulkMode, selected, onSelect, onOpen }: ImageGridCardProps) {
  return (
    <button
      type="button"
      onClick={() => (bulkMode ? onSelect(image.id) : onOpen(image))}
      aria-pressed={bulkMode ? selected : undefined}
      className={cn(
        'group relative flex flex-col overflow-hidden rounded-lg border bg-card text-left transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        selected ? 'border-primary ring-2 ring-primary/30' : 'border-card-border hover:border-primary/40',
      )}
      style={{ animationDelay: `${index * 20}ms` }}
    >
      <div className="relative aspect-[4/3] w-full overflow-hidden bg-muted">
        <MediaTilePreview image={image} />

        {image.favorite && !bulkMode && (
          <span className="absolute right-2 top-2 flex h-7 w-7 items-center justify-center rounded-full bg-black/45 backdrop-blur-sm">
            <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" />
          </span>
        )}

        {bulkMode && (
          <span
            className={cn(
              'absolute left-2 top-2 flex h-6 w-6 items-center justify-center rounded-full border-2 transition-colors',
              selected ? 'border-primary bg-primary' : 'border-white/90 bg-black/25',
            )}
          >
            {selected && <Check className="h-3.5 w-3.5 text-primary-foreground" strokeWidth={3} />}
          </span>
        )}
      </div>

      <div className="min-w-0 space-y-0.5 px-3 py-2.5">
        <p className="truncate text-sm font-semibold text-foreground">{image.name}</p>
        <p className="truncate text-sm text-muted-foreground">
          {formatDate(image.takenAt || image.createdAt)}
          {image.origin ? ` · ${image.origin}` : ''}
        </p>
      </div>
    </button>
  );
}
