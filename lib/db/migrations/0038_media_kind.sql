-- The project library holds every kind of media, not only images: a video, a
-- recording or any other file is stored by the same upload pipeline. The kind
-- and the reported content type are recorded with the object so the API and the
-- dashboard can group and preview it. Existing rows are images, which is the
-- default, so nothing has to be backfilled.
ALTER TABLE afucloud.images
  ADD COLUMN IF NOT EXISTS mime_type text,
  ADD COLUMN IF NOT EXISTS media_kind text NOT NULL DEFAULT 'image';
