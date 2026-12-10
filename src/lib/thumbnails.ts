// The dashboard card's picture comes in formats. Bump THUMBNAIL_FORMAT whenever the picture changes shape, so every
// older one counts as stale: the editor redraws it when the file next opens (src/editor/thumbnails.ts).
//   1, or absent: the first artboard of the first page on its own
//   2: the whole first page, every visible top-level node in its place, fit to the card (src/lib/page-thumbnail.ts)

export const THUMBNAIL_FORMAT = 2;

/** Whether a file's card picture needs drawing again: missing, older than the last edit, or an older format. */
export function thumbnailOutdated(file: {
  hasThumbnail: boolean;
  thumbnailAt: number | null | undefined;
  thumbnailFormat: number | null | undefined;
  lastEditedAt: number;
}): boolean {
  return (
    !file.hasThumbnail ||
    file.thumbnailAt === null ||
    file.thumbnailAt === undefined ||
    file.thumbnailAt < file.lastEditedAt ||
    (file.thumbnailFormat ?? 1) < THUMBNAIL_FORMAT
  );
}

/** A format a thumbnail upload claims, or 1 for anything that isn't a known one (older clients send none). */
export function thumbnailFormatOf(value: unknown): number {
  const format = typeof value === "string" ? Number(value) : value;
  return typeof format === "number" && Number.isInteger(format) && format >= 1 && format <= THUMBNAIL_FORMAT
    ? format
    : 1;
}
