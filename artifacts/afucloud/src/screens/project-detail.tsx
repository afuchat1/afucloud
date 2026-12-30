import { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { useParams, Link } from '@/lib/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  customFetchResponse,
  useGetProject,
  useGetProjectStats,
  useListImages,
  useToggleImageFavorite,
  getListImagesQueryKey,
  getGetProjectQueryKey,
  getListProjectsQueryKey,
  getGetProjectStatsQueryKey,
} from '@workspace/api-client-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';
import { formatBytes, formatDate } from '@/lib/utils';
import { cn } from '@/lib/utils';
import { API_BASE, resolveImageUrl } from '@/lib/api-base';
import { groupImagesByMonth, inspectImageFile } from '@/lib/image-metadata';
import { ImageGridCard } from '@/components/image-grid-card';
import {
  MediaDetailPreview,
  MediaTilePreview,
  mediaKindLabel,
  resolveMediaKind,
  type MediaKind,
} from '@/components/media-preview';
import { CompressionFacts } from '@/components/media-compression';
import {
  Upload, HardDrive, Star, Search,
  Trash2, Download, BarChart3, Key, Webhook, ArrowLeft,
  CloudUpload, X, CheckCircle2, AlertCircle, RotateCcw,
  RefreshCw, Check, Copy, Tag, FolderOpen, Layers,
  Loader2, PauseCircle, Play,
} from 'lucide-react';
import { projectPauseLabel } from '@/lib/pause';
import type { Image } from '@workspace/api-client-react';

// ─── Types ────────────────────────────────────────────────────────────────────

interface UploadItem {
  id: string;
  file: File;
  name: string;
  status: 'uploading' | 'done' | 'error';
  progress: number;
  error?: string;
  /** Set when the file could not be decoded, so it is dropped instead of uploaded. */
  broken?: boolean;
  width?: number | null;
  height?: number | null;
  takenAt?: string | null;
  origin?: string | null;
}

type Tab = 'images' | 'trash';

/** Account-wide storage allowance, shared by every project on the plan. */
interface StorageBilling {
  currentTier: string;
  usage: { storageBytes: number };
  limits: { storageBytes: number; maxFileSizeBytes: number };
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** Toolbar filter over the kinds of media a project library can hold. */
const MEDIA_KIND_FILTERS: Array<{ value: MediaKind | null; label: string }> = [
  { value: null, label: 'All' },
  { value: 'image', label: 'Images' },
  { value: 'video', label: 'Videos' },
  { value: 'audio', label: 'Audio' },
  { value: 'file', label: 'Files' },
];

/** Plural label of a kind, used by the empty state of a filtered library. */
const MEDIA_KIND_PLURALS: Record<MediaKind, string> = {
  image: 'images',
  video: 'videos',
  audio: 'audio',
  file: 'files',
};

function authHeaders() {
  return { 'Content-Type': 'application/json' };
}

function uploadWithProgress(
  url: string,
  file: File,
  onProgress: (pct: number) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    xhr.timeout = 5 * 60 * 1000;
    xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100)); };
    xhr.onload = () => {
      if (xhr.status < 300) {
        resolve();
        return;
      }
      try {
        const body = JSON.parse(xhr.responseText);
        reject(new Error(body.error || `HTTP ${xhr.status}`));
      } catch {
        reject(new Error(`HTTP ${xhr.status}`));
      }
    };
    xhr.onerror = () => reject(new Error('Network error during upload'));
    xhr.ontimeout = () => reject(new Error('Upload timed out'));
    xhr.send(file);
  });
}

const MAX_ACTIVE_UPLOADS = 3;
let activeUploads = 0;
const waitingUploads: Array<() => void> = [];

function withUploadSlot<T>(task: () => Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const start = () => {
      activeUploads += 1;
      task().then(resolve, reject).finally(() => {
        activeUploads -= 1;
        const next = waitingUploads.shift();
        if (next) next();
      });
    };
    if (activeUploads < MAX_ACTIVE_UPLOADS) start();
    else waitingUploads.push(start);
  });
}

async function withRetry<T>(task: () => Promise<T>, attempts = 3): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await task();
    } catch (error) {
      lastError = error;
      if (attempt === attempts - 1) break;
      await new Promise(resolve => setTimeout(resolve, 500 * (attempt + 1)));
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Upload failed');
}

// ─── Component ────────────────────────────────────────────────────────────────

export default function ProjectDetailPage() {
  const params = useParams();
  const projectId = params.id!;
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);

  // ── UI state ──────────────────────────────────────────────────────────────
  const [activeTab, setActiveTab] = useState<Tab>('images');
  const [search, setSearch] = useState('');
  const [albumFilter, setAlbumFilter] = useState<string | null>(null); // null=All, '__favs'=Favs, string=album
  const [kindFilter, setKindFilter] = useState<MediaKind | null>(null); // null=All kinds
  const [selectedImage, setSelectedImage] = useState<Image | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const [uploadQueue, setUploadQueue] = useState<UploadItem[]>([]);
  const [idCopied, setIdCopied] = useState(false);

  // ── Bulk select state ─────────────────────────────────────────────────────
  const [bulkMode, setBulkMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkAlbumInput, setBulkAlbumInput] = useState('');
  const [showBulkAlbum, setShowBulkAlbum] = useState(false);
  const [bulkTagInput, setBulkTagInput] = useState('');
  const [showBulkTag, setShowBulkTag] = useState(false);
  const [isBulkProcessing, setIsBulkProcessing] = useState(false);

  // ── Detail dialog edit state ──────────────────────────────────────────────
  const [editName, setEditName] = useState('');
  const [editAlbum, setEditAlbum] = useState('');
  const [editTags, setEditTags] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState('');
  const [isSavingDetails, setIsSavingDetails] = useState(false);

  // ── Queries ───────────────────────────────────────────────────────────────
  const { data: project, isLoading: projectLoading } = useGetProject(projectId);
  const { data: stats } = useGetProjectStats(projectId);
  const { data: billing } = useQuery<StorageBilling>({
    queryKey: ['billing', 'subscription'],
    queryFn: async () => {
      const res = await customFetchResponse(`${API_BASE}/v1/billing`, { headers: authHeaders() });
      if (!res.ok) throw new Error('Failed to load storage usage');
      return res.json();
    },
    retry: false,
  });
  const { data: imagesData, isLoading: imagesLoading } = useListImages(projectId, {
    search: search || undefined,
    kind: kindFilter ?? undefined,
    limit: '200',
  });

  const { data: trashData, isLoading: trashLoading, refetch: refetchTrash } = useQuery({
    queryKey: ['trash', projectId],
    queryFn: async () => {
      const res = await customFetchResponse(`${API_BASE}/v1/projects/${projectId}/images/trash`, { headers: authHeaders() });
      if (!res.ok) throw new Error('Failed to load trash');
      return res.json() as Promise<{ images: Image[]; total: number }>;
    },
    enabled: activeTab === 'trash',
  });

  const toggleFavoriteMutation = useToggleImageFavorite();

  // ── Paused project ────────────────────────────────────────────────────────
  const [resuming, setResuming] = useState(false);

  // A paused project serves nothing: its images are refused by the CDN and its
  // API keys answer 402, so the page says so and resumes it from here.
  async function handleResumeProject() {
    setResuming(true);
    try {
      const res = await customFetchResponse(`${API_BASE}/v1/projects/${projectId}/resume`, {
        method: 'POST',
        headers: authHeaders(),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: getGetProjectQueryKey(projectId) }),
        queryClient.invalidateQueries({ queryKey: getListProjectsQueryKey() }),
      ]);
      toast({ title: 'Project awake', description: 'It is serving its files and answering its API again.' });
    } catch (error) {
      toast({
        title: 'Could not wake the project up',
        description: (error as Error).message,
        variant: 'destructive',
      });
    } finally {
      setResuming(false);
    }
  }

  // A paused project accepts nothing new: clicking upload, dropping a file or
  // pasting one says so and points at the unpause action instead.
  const showPausedNotice = useCallback(() => {
    toast({
      title: 'This project is paused',
      description: 'Nothing can be uploaded while it is paused. Unpause it above to upload again.',
    });
  }, [toast]);

  // ── Derived ───────────────────────────────────────────────────────────────
  const allImages = imagesData?.images ?? [];

  const albums = useMemo(() => {
    const s = new Set<string>();
    allImages.forEach(img => { if (img.album) s.add(img.album); });
    return Array.from(s).sort();
  }, [allImages]);

  const filteredImages = useMemo(() => {
    if (albumFilter === '__favs') return allImages.filter(img => img.favorite);
    if (albumFilter) return allImages.filter(img => img.album === albumFilter);
    return allImages;
  }, [allImages, albumFilter]);

  const trashImages = trashData?.images ?? [];
  const projectPaused = Boolean(project?.pausedAt);
  const pendingUploads = uploadQueue.filter(it => it.status !== 'done').length;
  const storageUsed = billing?.usage.storageBytes ?? stats?.storageUsed ?? 0;
  const storageLimit = billing?.limits.storageBytes ?? 0;
  const storageFull = storageLimit > 0 && storageUsed >= storageLimit;
  const storagePercent = storageLimit > 0 ? Math.min(100, Math.round((storageUsed / storageLimit) * 100)) : 0;
  const groupedImages = useMemo(() => groupImagesByMonth<Image>(filteredImages), [filteredImages]);

  // ── Sync detail dialog state when selectedImage changes ───────────────────
  useEffect(() => {
    if (selectedImage) {
      setEditName(selectedImage.name);
      setEditAlbum(selectedImage.album ?? '');
      setEditTags(selectedImage.tags ?? []);
      setTagInput('');
    }
  }, [selectedImage?.id]);

  // ── Upload logic ──────────────────────────────────────────────────────────
  const updateQueueItem = useCallback((id: string, patch: Partial<UploadItem>) => {
    setUploadQueue(prev => prev.map(it => (it.id === id ? { ...it, ...patch } : it)));
  }, []);

  const uploadFile = useCallback(async (item: UploadItem) => {
    return withUploadSlot(async () => {
      updateQueueItem(item.id, { status: 'uploading', progress: 0 });
      try {
        const urlRes = await withRetry(async () => {
          const response = await customFetchResponse(`${API_BASE}/v1/projects/${projectId}/images/upload-url`, {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify({
              filename: item.file.name,
              contentType: item.file.type || 'application/octet-stream',
              name: item.file.name,
            size: item.file.size,
            }),
          });
          if (response.status >= 500) throw new Error(`Upload preparation failed (HTTP ${response.status})`);
          return response;
        });
      if (!urlRes.ok) {
        const body = await urlRes.json().catch(() => ({}));
        throw new Error(body.error || `Failed to prepare upload (HTTP ${urlRes.status})`);
      }
      const { uploadUrl, imageId, key } = await urlRes.json();
      await withRetry(() => uploadWithProgress(uploadUrl, item.file, (pct) => updateQueueItem(item.id, { progress: Math.round(pct * 0.9) })));
      const confirmRes = await withRetry(async () => {
        const response = await customFetchResponse(`${API_BASE}/v1/projects/${projectId}/images/confirm-upload`, {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({
            imageId,
            key,
            size: item.file.size,
            originalName: item.file.name,
            name: item.file.name,
            contentType: item.file.type || 'application/octet-stream',
            width: item.width ?? null,
            height: item.height ?? null,
            takenAt: item.takenAt ?? null,
            origin: item.origin ?? null,
          }),
        });
        if (response.status >= 500) throw new Error(`Upload confirmation failed (HTTP ${response.status})`);
        return response;
      });
      if (!confirmRes.ok) throw new Error(`Failed to confirm upload (HTTP ${confirmRes.status})`);
      await queryClient.invalidateQueries({ queryKey: getListImagesQueryKey(projectId) });
      updateQueueItem(item.id, { status: 'done', progress: 100 });
      queryClient.invalidateQueries({ queryKey: getGetProjectStatsQueryKey(projectId) });
      queryClient.invalidateQueries({ queryKey: ['billing', 'subscription'] });
      } catch (err) {
        updateQueueItem(item.id, { status: 'error', error: err instanceof Error ? err.message : 'Upload failed' });
      }
    });
  }, [projectId, queryClient, updateQueueItem]);

  const addFiles = useCallback(async (files: File[] | FileList) => {
    if (projectPaused) {
      showPausedNotice();
      return;
    }
    if (storageFull) {
      toast({
        title: 'Storage full',
        description: 'Your plan\'s storage is used up across all projects. Delete files or upgrade to upload more.',
        variant: 'destructive',
      });
      return;
    }
    // Every kind of file is accepted: video, audio, PDF, archives and so on.
    const fileArr = Array.from(files);
    if (fileArr.length === 0) return;
    // Only images are screened locally: broken images are dropped here, before they
    // are uploaded or shown anywhere. This is a plain file decode, not an AI call.
    // Anything that is not an image uploads as-is, without dimensions or capture data.
    const inspected = await Promise.all(fileArr.map(async file => ({
      file,
      inspection: file.type.startsWith('image/') ? await inspectImageFile(file) : null,
    })));
    const newItems: UploadItem[] = inspected.map(({ file, inspection }) => {
      const broken = Boolean(inspection && !inspection.ok);
      return {
        id: crypto.randomUUID(),
        file,
        name: file.name,
        status: broken ? 'error' as const : 'uploading' as const,
        progress: 0,
        error: broken ? inspection?.error : undefined,
        broken,
        width: inspection?.width ?? null,
        height: inspection?.height ?? null,
        takenAt: inspection?.takenAt ?? null,
        origin: inspection?.origin ?? null,
      };
    });
    setUploadQueue(prev => [...prev, ...newItems]);
    const dropped = newItems.filter(item => item.broken).length;
    if (dropped > 0) {
      toast({
        title: `${dropped} broken image${dropped === 1 ? '' : 's'} skipped`,
        description: 'Unreadable files are removed before they reach your gallery.',
        variant: 'destructive',
      });
    }
    newItems.filter(item => !item.broken).forEach(item => uploadFile(item));
  }, [uploadFile, toast, storageFull, projectPaused, showPausedNotice]);

  const retryUpload = useCallback((item: UploadItem) => {
    if (projectPaused) {
      showPausedNotice();
      return;
    }
    if (!item.broken) uploadFile(item);
  }, [uploadFile, projectPaused, showPausedNotice]);
  const dismissDoneItems = () => setUploadQueue(prev => prev.filter(it => it.status !== 'done'));

  // ── Clipboard paste ───────────────────────────────────────────────────────
  useEffect(() => {
    const handler = (e: ClipboardEvent) => {
      const files = Array.from(e.clipboardData?.files ?? []);
      if (files.length > 0) { e.preventDefault(); addFiles(files); }
    };
    document.addEventListener('paste', handler);
    return () => document.removeEventListener('paste', handler);
  }, [addFiles]);

  // ── Drag handlers ─────────────────────────────────────────────────────────
  const handleDragOver = (e: React.DragEvent) => { e.preventDefault(); setIsDragOver(true); };
  const handleDragLeave = (e: React.DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setIsDragOver(false); };
  const handleDrop = (e: React.DragEvent) => { e.preventDefault(); setIsDragOver(false); addFiles(e.dataTransfer.files); };

  // ── Bulk select ───────────────────────────────────────────────────────────
  const toggleSelect = (id: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };

  const selectAll = () => setSelectedIds(new Set(filteredImages.map(img => img.id)));
  const clearSelection = () => { setSelectedIds(new Set()); setBulkMode(false); setShowBulkAlbum(false); setShowBulkTag(false); };

  const handleBulkDelete = async () => {
    if (!confirm(`Move ${selectedIds.size} item${selectedIds.size !== 1 ? 's' : ''} to the Recycle Bin?`)) return;
    setIsBulkProcessing(true);
    await Promise.allSettled(Array.from(selectedIds).map(id =>
      customFetchResponse(`${API_BASE}/v1/projects/${projectId}/images/${id}`, { method: 'DELETE', headers: authHeaders() })
    ));
    queryClient.invalidateQueries({ queryKey: getListImagesQueryKey(projectId) });
    queryClient.invalidateQueries({ queryKey: getGetProjectStatsQueryKey(projectId) });
    toast({ title: `${selectedIds.size} item${selectedIds.size !== 1 ? 's' : ''} moved to Recycle Bin` });
    clearSelection();
    setIsBulkProcessing(false);
  };

  const handleBulkAlbum = async () => {
    if (!bulkAlbumInput.trim() && bulkAlbumInput !== '') return;
    setIsBulkProcessing(true);
    const album = bulkAlbumInput.trim() || null;
    await Promise.allSettled(Array.from(selectedIds).map(id =>
      customFetchResponse(`${API_BASE}/v1/projects/${projectId}/images/${id}`, {
        method: 'PATCH',
        headers: authHeaders(),
        body: JSON.stringify({ album }),
      })
    ));
    queryClient.invalidateQueries({ queryKey: getListImagesQueryKey(projectId) });
    toast({ title: album ? `Moved to album "${album}"` : 'Removed from album' });
    setBulkAlbumInput('');
    setShowBulkAlbum(false);
    setIsBulkProcessing(false);
  };

  const handleBulkTag = async () => {
    const tag = bulkTagInput.trim();
    if (!tag) return;
    setIsBulkProcessing(true);
    const images = allImages.filter(img => selectedIds.has(img.id));
    await Promise.allSettled(images.map(img => {
      const newTags = Array.from(new Set([...(img.tags ?? []), tag]));
      return customFetchResponse(`${API_BASE}/v1/projects/${projectId}/images/${img.id}`, {
        method: 'PATCH',
        headers: authHeaders(),
        body: JSON.stringify({ tags: newTags }),
      });
    }));
    queryClient.invalidateQueries({ queryKey: getListImagesQueryKey(projectId) });
    toast({ title: `Tag "${tag}" added to ${selectedIds.size} item${selectedIds.size !== 1 ? 's' : ''}` });
    setBulkTagInput('');
    setShowBulkTag(false);
    setIsBulkProcessing(false);
  };

  // ── Image actions (single) ────────────────────────────────────────────────
  const handleToggleFavorite = (imageId: string) => {
    toggleFavoriteMutation.mutate(
      { projectId, id: imageId },
      { onSuccess: () => queryClient.invalidateQueries({ queryKey: getListImagesQueryKey(projectId) }) },
    );
  };

  const handleSoftDelete = async (imageId: string) => {
    if (!confirm('Move this item to the Recycle Bin?')) return;
    try {
      const res = await customFetchResponse(`${API_BASE}/v1/projects/${projectId}/images/${imageId}`, { method: 'DELETE', headers: authHeaders() });
      if (res.ok) {
        queryClient.invalidateQueries({ queryKey: getListImagesQueryKey(projectId) });
        queryClient.invalidateQueries({ queryKey: getGetProjectStatsQueryKey(projectId) });
        setSelectedImage(null);
        toast({ title: 'Moved to Recycle Bin' });
      } else {
        const data = await res.json().catch(() => ({}));
        toast({ title: 'Delete failed', description: data.error || `Server returned ${res.status}`, variant: 'destructive' });
      }
    } catch {
      toast({ title: 'Delete failed', description: 'Network error — please try again', variant: 'destructive' });
    }
  };

  const handleRestore = async (imageId: string) => {
    try {
      const res = await customFetchResponse(`${API_BASE}/v1/projects/${projectId}/images/${imageId}/restore`, { method: 'POST', headers: authHeaders() });
      if (res.ok) {
        queryClient.invalidateQueries({ queryKey: ['trash', projectId] });
        queryClient.invalidateQueries({ queryKey: getListImagesQueryKey(projectId) });
        queryClient.invalidateQueries({ queryKey: getGetProjectStatsQueryKey(projectId) });
        toast({ title: 'Item restored' });
      } else toast({ title: 'Restore failed', description: 'Please try again', variant: 'destructive' });
    } catch { toast({ title: 'Restore failed', description: 'Network error', variant: 'destructive' }); }
  };

  const handlePermanentDelete = async (imageId: string, name: string) => {
    if (!confirm(`Permanently delete "${name}"? This cannot be undone.`)) return;
    try {
      const res = await customFetchResponse(`${API_BASE}/v1/projects/${projectId}/images/${imageId}/permanent`, { method: 'DELETE', headers: authHeaders() });
      if (res.ok) {
        queryClient.invalidateQueries({ queryKey: ['trash', projectId] });
        queryClient.invalidateQueries({ queryKey: ['billing', 'subscription'] });
        toast({ title: 'Permanently deleted' });
      } else {
        const data = await res.json().catch(() => ({}));
        toast({ title: 'Delete failed', description: data.error || `Server returned ${res.status}`, variant: 'destructive' });
      }
    } catch { toast({ title: 'Delete failed', description: 'Network error', variant: 'destructive' }); }
  };

  const handleEmptyTrash = async () => {
    const count = trashData?.images.length ?? 0;
    if (count === 0) return;
    if (!confirm(`Permanently delete all ${count} item${count !== 1 ? 's' : ''} in the Recycle Bin? This cannot be undone.`)) return;
    try {
      const res = await customFetchResponse(`${API_BASE}/v1/projects/${projectId}/images/trash`, { method: 'DELETE', headers: authHeaders() });
      if (res.ok) {
        const data = await res.json();
        queryClient.invalidateQueries({ queryKey: ['trash', projectId] });
        queryClient.invalidateQueries({ queryKey: ['billing', 'subscription'] });
        toast({ title: 'Recycle Bin emptied', description: `${data.count} items permanently deleted` });
      } else toast({ title: 'Failed to empty Recycle Bin', variant: 'destructive' });
    } catch { toast({ title: 'Failed to empty Recycle Bin', description: 'Network error', variant: 'destructive' }); }
  };

  const handleRestoreAll = async () => {
    const images = trashData?.images ?? [];
    if (images.length === 0) return;
    await Promise.all(images.map(img =>
      customFetchResponse(`${API_BASE}/v1/projects/${projectId}/images/${img.id}/restore`, { method: 'POST', headers: authHeaders() })
    ));
    queryClient.invalidateQueries({ queryKey: ['trash', projectId] });
    queryClient.invalidateQueries({ queryKey: getListImagesQueryKey(projectId) });
    queryClient.invalidateQueries({ queryKey: getGetProjectStatsQueryKey(projectId) });
    toast({ title: `${images.length} item${images.length !== 1 ? 's' : ''} restored` });
  };

  // ── Detail dialog: save name/tags/album ───────────────────────────────────
  const handleSaveImageDetails = async () => {
    if (!selectedImage) return;
    const updates: Record<string, unknown> = {};
    const nameTrimmed = editName.trim();
    if (nameTrimmed && nameTrimmed !== selectedImage.name) updates.name = nameTrimmed;
    const albumTrimmed = editAlbum.trim() || null;
    if (albumTrimmed !== (selectedImage.album ?? null)) updates.album = albumTrimmed;
    const tagsChanged = JSON.stringify(editTags.sort()) !== JSON.stringify((selectedImage.tags ?? []).slice().sort());
    if (tagsChanged) updates.tags = editTags;
    if (Object.keys(updates).length === 0) return;
    setIsSavingDetails(true);
    try {
      const res = await customFetchResponse(`${API_BASE}/v1/projects/${projectId}/images/${selectedImage.id}`, {
        method: 'PATCH',
        headers: authHeaders(),
        body: JSON.stringify(updates),
      });
      if (res.ok) {
        queryClient.invalidateQueries({ queryKey: getListImagesQueryKey(projectId) });
        toast({ title: 'Changes saved' });
        setSelectedImage(prev => prev ? { ...prev, ...updates, tags: (updates.tags ?? prev.tags) as string[], album: (updates.album as string | undefined) ?? prev.album } : null);
      } else toast({ title: 'Failed to save', description: 'Please try again', variant: 'destructive' });
    } catch { toast({ title: 'Failed to save', description: 'Network error', variant: 'destructive' }); }
    setIsSavingDetails(false);
  };

  const handleTagAdd = () => {
    const tag = tagInput.trim().toLowerCase().replace(/\s+/g, '-');
    if (!tag || editTags.includes(tag)) { setTagInput(''); return; }
    setEditTags(prev => [...prev, tag]);
    setTagInput('');
  };

  const handleTagRemove = (tag: string) => setEditTags(prev => prev.filter(t => t !== tag));

  // ── Guards ────────────────────────────────────────────────────────────────
  if (projectLoading) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <div className="w-8 h-8 border-2 border-primary border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }
  if (!project) {
    return <div className="text-center py-16"><p className="text-muted-foreground">Project not found</p></div>;
  }

  const filterChipClass = (active: boolean) =>
    cn(
      'flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm font-medium transition-colors',
      active
        ? 'border-primary/40 bg-primary/15 text-primary'
        : 'border-card-border bg-card text-muted-foreground hover:border-border hover:text-foreground',
    );

  return (
    <div className="space-y-6">
      <Link
        href="/projects"
        className="inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4" />
        Projects
      </Link>

      {project.pausedAt && (
        <div
          data-testid="banner-project-paused"
          className="flex flex-col gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex items-start gap-2">
            <PauseCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" aria-hidden="true" />
            <div className="space-y-1">
              <p className="text-sm font-semibold text-foreground" data-testid="text-project-paused-title">
                {resuming
                  ? 'Waking this project up…'
                  : `This project is paused — ${projectPauseLabel(project.pauseReason)}`}
              </p>
              <p className="text-sm text-muted-foreground" data-testid="text-project-paused-detail">
                {resuming
                  ? 'It was asleep, so it is starting again. Its files and API requests come back in a moment.'
                  : 'While it is paused its files are not served from the CDN, its API keys answer 402 and it accepts no uploads. Unpause it to use it again.'}
              </p>
            </div>
          </div>
          <Button
            size="sm"
            className="shrink-0 gap-2"
            onClick={handleResumeProject}
            disabled={resuming}
            data-testid="button-resume-project"
          >
            {resuming ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
            {resuming ? 'Waking up…' : 'Unpause project'}
          </Button>
        </div>
      )}

      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-2">
          <h1 className="break-words text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">{project.name}</h1>
          {project.description && (
            <p className="break-words text-sm text-muted-foreground">{project.description}</p>
          )}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-sm text-muted-foreground">
            <span className="inline-flex items-center gap-1.5"><Layers className="h-4 w-4" />{stats?.totalImages ?? 0} files</span>
            <span className="inline-flex items-center gap-1.5"><HardDrive className="h-4 w-4" />{formatBytes(stats?.storageUsed ?? 0)}</span>
            <span className="inline-flex items-center gap-1.5"><Star className="h-4 w-4" />{stats?.favoriteImages ?? 0} favorites</span>
            <span className="inline-flex items-center gap-1.5"><BarChart3 className="h-4 w-4" />{stats?.apiRequests ?? 0} requests</span>
          </div>
          {storageLimit > 0 && (
            <div className="max-w-xs space-y-1.5 pt-1">
              <div className="flex items-center justify-between gap-3">
                <span className={cn('inline-flex items-center gap-1.5 text-sm', storageFull ? 'font-medium text-destructive' : 'text-muted-foreground')}>
                  <HardDrive className="h-4 w-4" />
                  {formatBytes(storageUsed)} of {formatBytes(storageLimit)} storage
                </span>
                <span className={cn('text-sm font-semibold', storageFull ? 'text-destructive' : 'text-muted-foreground')}>
                  {storageFull ? 'Full' : `${storagePercent}%`}
                </span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                <div
                  className={cn('h-full rounded-full transition-all', storageFull ? 'bg-destructive' : 'bg-primary')}
                  style={{ width: `${storagePercent}%` }}
                />
              </div>
              <p className="text-sm text-muted-foreground">Shared by all your projects on this plan</p>
            </div>
          )}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            className="gap-2"
            title={`Project ID: ${projectId}`}
            onClick={() => {
              navigator.clipboard.writeText(projectId);
              setIdCopied(true);
              toast({ title: 'Project ID copied', description: 'Use it with your API key to call the API.' });
              setTimeout(() => setIdCopied(false), 2000);
            }}
          >
            {idCopied ? <Check className="h-4 w-4 text-green-600" /> : <Copy className="h-4 w-4" />}
            {idCopied ? 'Copied' : 'Copy project ID'}
          </Button>
          <Link href={`/projects/detail/analytics?id=${projectId}`}>
            <Button variant="outline" size="sm" className="gap-2"><BarChart3 className="h-4 w-4" />Analytics</Button>
          </Link>
          <Link href={`/projects/detail/api-keys?id=${projectId}`}>
            <Button variant="outline" size="sm" className="gap-2"><Key className="h-4 w-4" />API Keys</Button>
          </Link>
          <Link href={`/projects/detail/webhooks?id=${projectId}`}>
            <Button variant="outline" size="sm" className="gap-2"><Webhook className="h-4 w-4" />Webhooks</Button>
          </Link>
        </div>
      </div>

      <div className="flex w-fit items-center gap-1 rounded-lg border border-card-border bg-card p-1">
        {(['images', 'trash'] as Tab[]).map(tab => (
          <button
            key={tab}
            onClick={() => setActiveTab(tab)}
            className={cn(
              'flex items-center gap-2 rounded-md px-3.5 py-1.5 text-sm font-semibold transition-colors',
              activeTab === tab ? 'bg-primary/15 text-primary' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {tab === 'trash' ? <Trash2 className="h-4 w-4" /> : <Layers className="h-4 w-4" />}
            {tab === 'images' ? 'Library' : 'Recycle Bin'}
            {tab === 'images' && allImages.length > 0 && (
              <span className="text-sm font-semibold opacity-70">{allImages.length}</span>
            )}
            {tab === 'trash' && trashImages.length > 0 && (
              <span className="rounded-full bg-destructive/15 px-1.5 text-sm font-semibold text-destructive">{trashImages.length}</span>
            )}
          </button>
        ))}
      </div>

      {/* ── LIBRARY TAB ──────────────────────────────────────────────────────── */}
      {activeTab === 'images' && (
        <>
          {storageFull && (
            <div
              role="alert"
              className="flex flex-wrap items-center gap-2 rounded-md border border-destructive/20 bg-destructive/5 px-3 py-2 text-sm text-destructive"
            >
              <span>
                Storage full — uploads are paused on all your projects. Delete files or upgrade your plan to free
                space.
              </span>
              <Link
                href="/#pricing"
                className="inline-flex items-center rounded-md border border-input px-2.5 py-1.5 text-xs font-semibold text-foreground transition-colors hover:bg-muted"
              >
                View plans
              </Link>
            </div>
          )}
          {/* Toolbar */}
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  placeholder="Search files"
                  value={search}
                  onChange={e => setSearch(e.target.value)}
                  className="h-10 pl-9"
                />
              </div>
              <Button
                variant={bulkMode ? 'secondary' : 'outline'}
                size="icon"
                className="h-10 w-10 shrink-0"
                onClick={() => { setBulkMode(v => !v); setSelectedIds(new Set()); }}
                aria-label={bulkMode ? 'Exit selection' : 'Select files'}
              >
                <Layers className="h-4 w-4" />
              </Button>
              <Button
                onClick={() => (projectPaused ? showPausedNotice() : fileInputRef.current?.click())}
                disabled={storageFull && !projectPaused}
                title={
                  projectPaused
                    ? 'Paused — unpause this project to upload'
                    : storageFull
                      ? 'Storage full — delete files or upgrade your plan'
                      : undefined
                }
                className="h-10 shrink-0 gap-2 px-4"
              >
                <Upload className="h-4 w-4" />
                <span className="hidden sm:inline">Upload</span>
              </Button>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                onChange={e => e.target.files && addFiles(e.target.files)}
                className="hidden"
              />
            </div>

            {/* Kind filter: any kind of media can live in the library. */}
            <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter by kind">
              {MEDIA_KIND_FILTERS.map(option => (
                <button
                  key={option.label}
                  type="button"
                  onClick={() => setKindFilter(option.value)}
                  aria-pressed={kindFilter === option.value}
                  className={filterChipClass(kindFilter === option.value)}
                >
                  {option.label}
                </button>
              ))}
            </div>

            {(albums.length > 0 || allImages.some(img => img.favorite)) && (
              <div className="-mx-1 flex items-center gap-2 overflow-x-auto px-1 pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                <button onClick={() => setAlbumFilter(null)} className={filterChipClass(albumFilter === null)}>
                  All
                  <span className="opacity-70">{allImages.length}</span>
                </button>
                {allImages.some(img => img.favorite) && (
                  <button
                    onClick={() => setAlbumFilter(albumFilter === '__favs' ? null : '__favs')}
                    className={filterChipClass(albumFilter === '__favs')}
                  >
                    <Star className="h-3.5 w-3.5" />
                    Favorites
                    <span className="opacity-70">{allImages.filter(img => img.favorite).length}</span>
                  </button>
                )}
                {albums.map(album => (
                  <button
                    key={album}
                    onClick={() => setAlbumFilter(albumFilter === album ? null : album)}
                    className={filterChipClass(albumFilter === album)}
                  >
                    {album}
                    <span className="opacity-70">{allImages.filter(img => img.album === album).length}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Upload queue */}
          {uploadQueue.length > 0 && (
            <div className="rounded-lg border border-card-border bg-card px-4 py-3">
              <div className="mb-3 flex items-center justify-between">
                <p className="text-sm font-semibold text-foreground">
                  Uploads
                  {pendingUploads > 0 && <span className="ml-2 font-normal text-muted-foreground">{pendingUploads} in progress</span>}
                </p>
                <Button variant="ghost" size="sm" className="h-8 px-2 text-sm" onClick={dismissDoneItems}>Clear done</Button>
              </div>
              <div className="max-h-56 space-y-2.5 overflow-y-auto pr-1">
                {uploadQueue.map(item => (
                  <div key={item.id} className="flex items-center gap-3">
                    <div className="w-5 shrink-0">
                      {item.status === 'done' && <CheckCircle2 className="h-4 w-4 text-primary" />}
                      {item.status === 'error' && <AlertCircle className="h-4 w-4 text-destructive" />}
                      {item.status === 'uploading' && <div className="h-4 w-4 animate-spin rounded-full border-2 border-primary border-t-transparent" />}
                    </div>
                    <div className="min-w-0 flex-1 space-y-1">
                      <p className="truncate text-sm font-medium text-foreground">{item.name}</p>
                      {item.status === 'uploading' && (
                        <div className="h-1 overflow-hidden rounded-full bg-muted">
                          <div className="h-full rounded-full bg-primary transition-all duration-200" style={{ width: `${item.progress}%` }} />
                        </div>
                      )}
                      {item.status === 'error' && <p className="text-sm text-destructive">{item.error}</p>}
                    </div>
                    <div className="w-14 shrink-0 text-right text-sm text-muted-foreground">
                      {item.status === 'uploading' && `${item.progress}%`}
                      {item.status === 'done' && <span className="text-primary">Done</span>}
                      {item.status === 'error' && !item.broken && (
                        <button onClick={() => retryUpload(item)} className="inline-flex items-center gap-1 text-sm text-primary hover:underline">
                          <RefreshCw className="h-3.5 w-3.5" />Retry
                        </button>
                      )}
                    </div>
                    {item.status !== 'uploading' && (
                      <button
                        onClick={() => setUploadQueue(prev => prev.filter(i => i.id !== item.id))}
                        aria-label="Dismiss upload"
                        className="shrink-0 text-muted-foreground hover:text-foreground"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Gallery */}
          <div
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            className="relative min-h-[160px]"
          >
            {isDragOver && (
              <div className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center rounded-xl bg-background/85">
                {projectPaused ? (
                  <>
                    <PauseCircle className="mb-2 h-8 w-8 text-amber-600" strokeWidth={1.5} />
                    <p className="text-sm font-semibold text-foreground">Paused — unpause to upload</p>
                  </>
                ) : (
                  <>
                    <CloudUpload className="mb-2 h-8 w-8 text-primary" strokeWidth={1.5} />
                    <p className="text-sm font-semibold text-primary">Drop to upload</p>
                  </>
                )}
              </div>
            )}

            {bulkMode && filteredImages.length > 0 && (
              <div className="mb-3 flex items-center gap-3 px-1">
                <button
                  onClick={selectedIds.size === filteredImages.length ? clearSelection : selectAll}
                  className="flex items-center gap-2 text-sm text-muted-foreground transition-colors hover:text-foreground"
                >
                  <span
                    className={cn(
                      'flex h-4 w-4 items-center justify-center rounded border-2 transition-colors',
                      selectedIds.size === filteredImages.length ? 'border-primary bg-primary' : 'border-border',
                    )}
                  >
                    {selectedIds.size === filteredImages.length && <Check className="h-3 w-3 text-primary-foreground" strokeWidth={3} />}
                  </span>
                  {selectedIds.size === filteredImages.length ? 'Deselect all' : 'Select all'}
                </button>
                {selectedIds.size > 0 && <span className="text-sm font-medium text-primary">{selectedIds.size} selected</span>}
              </div>
            )}

            {imagesLoading ? (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 xl:grid-cols-4">
                {[...Array(8)].map((_, i) => (
                  <div key={i} className="aspect-[4/3] animate-pulse rounded-lg border border-card-border bg-card" />
                ))}
              </div>
            ) : filteredImages.length > 0 ? (
              <div className={cn('space-y-8 transition-opacity', isDragOver && 'opacity-40')}>
                {groupedImages.map(group => (
                  <section key={group.key} className="space-y-3">
                    <div className="flex items-baseline justify-between gap-3 border-b border-border/60 pb-2">
                      <h2 className="text-sm font-semibold text-foreground">{group.label}</h2>
                      <span className="text-sm text-muted-foreground">{group.images.length}</span>
                    </div>
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 xl:grid-cols-4">
                      {group.images.map((image, index) => (
                        <ImageGridCard
                          key={image.id}
                          image={image}
                          index={index}
                          bulkMode={bulkMode}
                          selected={selectedIds.has(image.id)}
                          onSelect={toggleSelect}
                          onOpen={setSelectedImage}
                        />
                      ))}
                    </div>
                  </section>
                ))}
              </div>
            ) : search.trim() ? (
              <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border/70 px-6 py-16 text-center">
                <Search className="mb-3 h-8 w-8 text-muted-foreground" strokeWidth={1.5} />
                <p className="text-sm font-semibold text-foreground">No files match “{search.trim()}”</p>
                <button onClick={() => setSearch('')} className="mt-1 text-sm text-primary hover:underline">Clear search</button>
              </div>
            ) : albumFilter ? (
              <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border/70 px-6 py-16 text-center">
                <FolderOpen className="mb-3 h-8 w-8 text-muted-foreground" strokeWidth={1.5} />
                <p className="text-sm font-semibold text-foreground">Nothing in this view</p>
                <button onClick={() => setAlbumFilter(null)} className="mt-1 text-sm text-primary hover:underline">Show all files</button>
              </div>
            ) : kindFilter ? (
              <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border/70 px-6 py-16 text-center">
                <Layers className="mb-3 h-8 w-8 text-muted-foreground" strokeWidth={1.5} />
                <p className="text-sm font-semibold text-foreground">
                  No {MEDIA_KIND_PLURALS[kindFilter]} in this library
                </p>
                <button onClick={() => setKindFilter(null)} className="mt-1 text-sm text-primary hover:underline">Show all files</button>
              </div>
            ) : (
              <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border/70 px-6 py-16 text-center">
                <div className="mb-4 rounded-full border border-card-border bg-card p-3">
                  <Layers className="h-6 w-6 text-muted-foreground" strokeWidth={1.5} />
                </div>
                <p className="text-base font-semibold text-foreground">No files yet</p>
                <p className="mt-1 text-sm text-muted-foreground">
                  {projectPaused ? 'Unpause this project to upload files.' : 'Upload files to start this library.'}
                </p>
                <Button
                  className="mt-5 gap-2"
                  onClick={() => (projectPaused ? showPausedNotice() : fileInputRef.current?.click())}
                >
                  <Upload className="h-4 w-4" />
                  {projectPaused ? 'Unpause to upload' : 'Upload files'}
                </Button>
              </div>
            )}
          </div>
        </>
      )}

      {/* ── TRASH TAB ─────────────────────────────────────────────────────────────── */}
      {activeTab === 'trash' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted-foreground">
              {trashLoading
                ? 'Loading…'
                : trashImages.length === 0
                  ? 'Recycle Bin is empty'
                  : `${trashImages.length} item${trashImages.length !== 1 ? 's' : ''} · not counted in storage`}
            </p>
            {trashImages.length > 0 && (
              <div className="flex items-center gap-2">
                <Button variant="outline" size="sm" className="gap-2" onClick={handleRestoreAll}>
                  <RotateCcw className="h-4 w-4" />Restore all
                </Button>
                <Button variant="destructive" size="sm" className="gap-2" onClick={handleEmptyTrash}>
                  <Trash2 className="h-4 w-4" />Empty bin
                </Button>
              </div>
            )}
          </div>

          {trashLoading ? (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 xl:grid-cols-4">
              {[...Array(4)].map((_, i) => (
                <div key={i} className="aspect-[4/3] animate-pulse rounded-lg border border-card-border bg-card" />
              ))}
            </div>
          ) : trashImages.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border/70 px-6 py-16 text-center">
              <Trash2 className="mb-3 h-8 w-8 text-muted-foreground" strokeWidth={1.5} />
              <p className="text-sm font-semibold text-foreground">Recycle Bin is empty</p>
              <p className="mt-1 text-sm text-muted-foreground">Deleted files stay here until you remove them for good.</p>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 xl:grid-cols-4">
              {trashImages.map(image => (
                <div key={image.id} className="overflow-hidden rounded-lg border border-card-border bg-card">
                  <div className="relative aspect-[4/3] overflow-hidden bg-muted opacity-60 grayscale">
                    <MediaTilePreview image={image} />
                  </div>
                  <div className="space-y-2 p-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-foreground">{image.name}</p>
                      {image.deletedAt && <p className="text-sm text-muted-foreground">Deleted {formatDate(image.deletedAt)}</p>}
                    </div>
                    <div className="flex items-center gap-2">
                      <Button variant="outline" size="sm" className="h-8 flex-1 gap-1.5" onClick={() => handleRestore(image.id)}>
                        <RotateCcw className="h-3.5 w-3.5" />Restore
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 text-muted-foreground hover:text-destructive"
                        aria-label={`Delete ${image.name} permanently`}
                        onClick={() => handlePermanentDelete(image.id, image.name)}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ── Bulk action floating bar ──────────────────────────────────────────── */}
      {bulkMode && selectedIds.size > 0 && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 min-w-[320px]">
          <div className="flex flex-col gap-2 rounded-xl border border-border bg-background shadow-xl px-4 py-3">
            <div className="flex items-center gap-3">
              <span className="text-sm font-semibold text-foreground">{selectedIds.size} selected</span>
              <div className="w-px h-4 bg-border" />
              <Button size="sm" variant="outline" className="gap-1.5 text-xs" onClick={() => { setShowBulkAlbum(v => !v); setShowBulkTag(false); }} disabled={isBulkProcessing}>
                <FolderOpen className="h-3.5 w-3.5" />Album
              </Button>
              <Button size="sm" variant="outline" className="gap-1.5 text-xs" onClick={() => { setShowBulkTag(v => !v); setShowBulkAlbum(false); }} disabled={isBulkProcessing}>
                <Tag className="h-3.5 w-3.5" />Tag
              </Button>
              <Button size="sm" variant="destructive" className="text-xs" onClick={handleBulkDelete} disabled={isBulkProcessing}>
                {isBulkProcessing ? <div className="h-3.5 w-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
              </Button>
              <button onClick={clearSelection} className="ml-auto text-muted-foreground hover:text-foreground transition-colors">
                <X className="h-4 w-4" />
              </button>
            </div>
            {/* Album input */}
            {showBulkAlbum && (
              <div className="flex items-center gap-2 pt-1 border-t border-border">
                <Input
                  value={bulkAlbumInput}
                  onChange={e => setBulkAlbumInput(e.target.value)}
                  onKeyDown={e => e.key === 'Enter' && handleBulkAlbum()}
                  placeholder="Album name (leave blank to remove)"
                  className="h-8 text-xs flex-1"
                  autoFocus
                />
                <Button size="sm" className="h-8 text-xs px-3" onClick={handleBulkAlbum} disabled={isBulkProcessing}>
                  Move
                </Button>
              </div>
            )}
            {/* Tag input */}
            {showBulkTag && (
              <div className="flex items-center gap-2 pt-1 border-t border-border">
                <Input
                  value={bulkTagInput}
                  onChange={e => setBulkTagInput(e.target.value)}
                  onKeyDown={e => e.key === 'Enter' && handleBulkTag()}
                  placeholder="Tag to add to selected"
                  className="h-8 text-xs flex-1"
                  autoFocus
                />
                <Button size="sm" className="h-8 text-xs px-3" onClick={handleBulkTag} disabled={isBulkProcessing}>
                  Add
                </Button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── Item detail ────────────────────────────────────────────────────────── */}
      <Dialog open={!!selectedImage} onOpenChange={() => setSelectedImage(null)}>
        <DialogContent
          className="max-h-[calc(100dvh-1rem)] w-[calc(100%-1rem)] max-w-4xl overflow-hidden p-0 sm:max-h-[92vh]"
          onOpenAutoFocus={event => event.preventDefault()}
        >
          {selectedImage && (
            <div className="grid max-h-[calc(100dvh-1rem)] overflow-y-auto sm:max-h-[92vh] sm:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] sm:overflow-hidden">
              <div className="flex min-h-[200px] items-center justify-center bg-black/40 p-4 sm:min-h-0 sm:p-6">
                <MediaDetailPreview image={selectedImage} />
              </div>

              <div className="min-w-0 space-y-5 overflow-y-auto p-4 sm:max-h-[92vh] sm:p-6 sm:pr-12">
                <DialogHeader>
                  <DialogTitle className="text-base">
                    {mediaKindLabel(resolveMediaKind(selectedImage))} details
                  </DialogTitle>
                </DialogHeader>

                <div className="min-w-0 space-y-1.5">
                  <label className="text-sm font-medium text-muted-foreground">Name</label>
                  <Input value={editName} onChange={e => setEditName(e.target.value)} className="text-sm" />
                </div>

                <div className="space-y-1.5">
                  <label className="text-sm font-medium text-muted-foreground">Album</label>
                  <Input
                    value={editAlbum}
                    onChange={e => setEditAlbum(e.target.value)}
                    placeholder="Add to album"
                    className="text-sm"
                    list="album-suggestions"
                  />
                  <datalist id="album-suggestions">
                    {albums.map(a => <option key={a} value={a} />)}
                  </datalist>
                </div>

                <div className="space-y-2">
                  <label className="text-sm font-medium text-muted-foreground">Tags</label>
                  <div className="flex min-h-8 flex-wrap items-center gap-1.5">
                    {editTags.map(tag => (
                      <span key={tag} className="flex items-center gap-1 rounded-full bg-muted px-2.5 py-1 text-sm font-medium text-foreground">
                        {tag}
                        <button onClick={() => handleTagRemove(tag)} aria-label={`Remove ${tag}`} className="text-muted-foreground hover:text-foreground">
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </span>
                    ))}
                    <Input
                      value={tagInput}
                      onChange={e => setTagInput(e.target.value)}
                      onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); handleTagAdd(); } }}
                      placeholder="Add tag"
                      className="h-8 w-28 rounded-full text-sm"
                    />
                  </div>
                </div>

                <dl className="grid grid-cols-2 gap-3 rounded-lg border border-card-border bg-muted/20 p-3 text-sm">
                  <div><dt className="text-muted-foreground">Format</dt><dd className="font-medium text-foreground">{selectedImage.format.toUpperCase()}</dd></div>
                  <CompressionFacts image={selectedImage} />
                  {selectedImage.width && selectedImage.height && (
                    <div><dt className="text-muted-foreground">Dimensions</dt><dd className="font-medium text-foreground">{selectedImage.width} × {selectedImage.height}px</dd></div>
                  )}
                  <div><dt className="text-muted-foreground">Taken</dt><dd className="font-medium text-foreground">{formatDate(selectedImage.takenAt || selectedImage.createdAt)}</dd></div>
                  <div><dt className="text-muted-foreground">Origin</dt><dd className="truncate font-medium text-foreground">{selectedImage.origin || 'Not recorded'}</dd></div>
                  <div><dt className="text-muted-foreground">Uploaded</dt><dd className="font-medium text-foreground">{formatDate(selectedImage.createdAt)}</dd></div>
                </dl>

                <div className="space-y-1.5">
                  <p className="text-sm font-medium text-muted-foreground">Public URL</p>
                  <div className="flex items-center gap-2">
                    <code className="flex-1 truncate rounded bg-muted px-3 py-2 text-sm text-foreground">
                      {resolveImageUrl(selectedImage.publicUrl || selectedImage.url)}
                    </code>
                    <Button
                      variant="outline"
                      size="sm"
                      className="shrink-0"
                      onClick={() => navigator.clipboard.writeText(resolveImageUrl(selectedImage.publicUrl || selectedImage.url))}
                    >
                      Copy
                    </Button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4">
                  <Button variant="outline" size="sm" className="gap-2" onClick={() => handleToggleFavorite(selectedImage.id)}>
                    <Star className={cn('h-4 w-4', selectedImage.favorite && 'fill-amber-400 text-amber-400')} />
                    {selectedImage.favorite ? 'Unfavorite' : 'Favorite'}
                  </Button>
                  <Button variant="outline" size="sm" asChild className="gap-2">
                    <a href={(selectedImage as Image & { downloadUrl?: string }).downloadUrl || selectedImage.url} download>
                      <Download className="h-4 w-4" />Download
                    </a>
                  </Button>
                  <div className="flex w-full items-center gap-2 sm:ml-auto sm:w-auto">
                    <Button size="sm" onClick={handleSaveImageDetails} disabled={isSavingDetails} className="flex-1 gap-2 sm:flex-none">
                      {isSavingDetails && <div className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-primary-foreground border-t-transparent" />}
                      Save changes
                    </Button>
                    <Button variant="destructive" size="sm" className="gap-2" onClick={() => handleSoftDelete(selectedImage.id)}>
                      <Trash2 className="h-4 w-4" />Delete
                    </Button>
                  </div>
                </div>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
