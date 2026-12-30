-- AfuCloud compresses every image it stores: the upload is re-encoded at its
-- original pixel dimensions before it joins the library, and only the smaller
-- bytes are kept. The original byte count travels with the row so the API and
-- the dashboard report the measured saving rather than an estimate, and
-- `compression` records which pass produced the stored object (null means the
-- upload was already the smaller file and was kept untouched).
ALTER TABLE afucloud.images
  ADD COLUMN IF NOT EXISTS original_size integer,
  ADD COLUMN IF NOT EXISTS compression text;
