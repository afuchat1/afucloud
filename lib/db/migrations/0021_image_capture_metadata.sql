-- Capture metadata for uploaded images: when the photo was taken and where it came from.
-- Additive and nullable, so existing rows stay valid.
ALTER TABLE afucloud.images ADD COLUMN IF NOT EXISTS taken_at timestamp with time zone;
ALTER TABLE afucloud.images ADD COLUMN IF NOT EXISTS origin text;
