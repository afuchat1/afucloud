import { useState } from 'react';
import { ExternalLink, File as FileIcon, ImageOff, Music, Play } from 'lucide-react';
import { resolveImageUrl } from '@/lib/api-base';
import type { Image } from '@workspace/api-client-react';

export type MediaKind = NonNullable<Image['mediaKind']>;

const KIND_LABELS: Record<MediaKind, string> = {
  image: 'Image',
  video: 'Video',
  audio: 'Audio',
  file: 'File',
};

/**
 * What an item is. Older rows were always images, so an item without a MIME type
 * still counts as an image.
 */
export function resolveMediaKind(image: Pick<Image, 'mediaKind' | 'mimeType'>): MediaKind {
  if (image.mediaKind) return image.mediaKind;
  const prefix = (image.mimeType ?? '').toLowerCase().split('/')[0];
  if (prefix === 'image' || prefix === 'video' || prefix === 'audio') return prefix;
  return image.mimeType ? 'file' : 'image';
}

export function mediaKindLabel(kind: MediaKind): string {
  return KIND_LABELS[kind];
}

/**
 * Gallery tile preview. It fills its parent, which must be positioned (`relative`)
 * because the video play badge is overlaid on it.
 */
export function MediaTilePreview({ image }: { image: Image }) {
  const [failed, setFailed] = useState(false);
  const kind = resolveMediaKind(image);
  const source = resolveImageUrl(image.publicUrl || image.url);

  if (kind === 'video') {
    return (
      <>
        <video
          src={source}
          muted
          playsInline
          preload="metadata"
          aria-label={image.name}
          className="h-full w-full bg-black object-cover"
        />
        <span className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <span className="flex h-9 w-9 items-center justify-center rounded-full bg-black/55 backdrop-blur-sm">
            <Play className="h-4 w-4 fill-white text-white" />
          </span>
        </span>
      </>
    );
  }

  if (kind === 'audio') {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-3 text-muted-foreground">
        <Music className="h-7 w-7" strokeWidth={1.5} />
        <span className="w-full truncate text-center text-sm">{image.name}</span>
      </div>
    );
  }

  if (kind === 'file') {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-3 text-muted-foreground">
        <FileIcon className="h-7 w-7" strokeWidth={1.5} />
        <span className="w-full truncate text-center text-sm uppercase">{image.format || 'File'}</span>
      </div>
    );
  }

  if (failed) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-2 text-muted-foreground">
        <ImageOff className="h-6 w-6" strokeWidth={1.5} />
        <span className="text-sm">Preview unavailable</span>
      </div>
    );
  }

  return (
    <img
      src={source}
      alt={image.name}
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
      className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.04]"
    />
  );
}

/** Large preview shown inside the item detail dialog, on its dark backdrop. */
export function MediaDetailPreview({ image }: { image: Image }) {
  const [failed, setFailed] = useState(false);
  const kind = resolveMediaKind(image);
  const source = resolveImageUrl(image.publicUrl || image.url);

  if (kind === 'video') {
    return (
      <video
        src={source}
        controls
        playsInline
        preload="metadata"
        aria-label={image.name}
        className="max-h-[40vh] w-full max-w-full rounded bg-black object-contain sm:max-h-[80vh]"
      />
    );
  }

  if (kind === 'audio') {
    return (
      <div className="w-full max-w-md space-y-3 text-center">
        <Music className="mx-auto h-10 w-10 text-white/70" strokeWidth={1.5} />
        <p className="truncate text-sm font-medium text-white">{image.name}</p>
        <audio src={source} controls className="w-full" />
      </div>
    );
  }

  if (kind === 'file') {
    return (
      <div className="w-full max-w-md space-y-3 text-center">
        <FileIcon className="mx-auto h-10 w-10 text-white/70" strokeWidth={1.5} />
        <p className="truncate text-sm font-medium text-white">{image.name}</p>
        <a
          href={source}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1.5 rounded-md border border-white/25 px-3 py-1.5 text-sm font-semibold text-white transition-colors hover:bg-white/10"
        >
          <ExternalLink className="h-4 w-4" />Open file
        </a>
      </div>
    );
  }

  if (failed) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 text-white/70">
        <ImageOff className="h-6 w-6" strokeWidth={1.5} />
        <span className="text-sm">Preview unavailable</span>
      </div>
    );
  }

  return (
    <img
      src={source}
      alt={image.name}
      onError={() => setFailed(true)}
      className="max-h-[40vh] w-auto max-w-full rounded object-contain sm:max-h-[80vh]"
    />
  );
}
