import { pgSchema, text, timestamp, uuid, boolean, integer } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { projectsTable } from "./projects";

const afucloudSchema = pgSchema("afucloud");

export const imagesTable = afucloudSchema.table("images", {
  id: uuid("id").primaryKey().defaultRandom(),
  projectId: uuid("project_id").notNull().references(() => projectsTable.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  originalName: text("original_name"),
  storageKey: text("storage_key").notNull(),
  format: text("format").notNull(),
  /** What the browser reported when the file was uploaded. */
  mimeType: text("mime_type"),
  /** image | video | audio | file — one library holds every kind of media. */
  mediaKind: text("media_kind").notNull().default("image"),
  size: integer("size").notNull().default(0),
  /** Bytes the file had when it arrived, before the compression pass. */
  originalSize: integer("original_size"),
  /** What the pass produced ("jpg" or "webp"); null when the upload was already
   * the smaller file and was stored untouched. */
  compression: text("compression"),
  width: integer("width"),
  height: integer("height"),
  favorite: boolean("favorite").notNull().default(false),
  tags: text("tags").array().notNull().default([]),
  album: text("album"),
  /** When the photo was taken (EXIF DateTimeOriginal), falling back to the file timestamp. */
  takenAt: timestamp("taken_at", { withTimezone: true }),
  /** Capture origin: camera/device reported by the file, or "Web upload". */
  origin: text("origin"),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const insertImageSchema = createInsertSchema(imagesTable).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertImage = z.infer<typeof insertImageSchema>;
export type Image = typeof imagesTable.$inferSelect;
