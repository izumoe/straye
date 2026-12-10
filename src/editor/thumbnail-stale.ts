import { thumbnailOutdated } from "~/lib/thumbnails";

/**
 * Whether the dashboard card is out of date when the file opens: no picture, one drawn before the last edit
 * (agents edit with no browser, and a room only started drawing for them later), or one in an older format, like the
 * first artboard alone. A picture of unknown age or format counts as out of date, so it is redrawn once.
 */
export function thumbnailStale(file: {
  thumbnailUrl: string | null;
  thumbnailAt: number | null;
  thumbnailFormat?: number | null;
  lastEditedAt: number;
}) {
  return thumbnailOutdated({
    hasThumbnail: !!file.thumbnailUrl,
    thumbnailAt: file.thumbnailAt,
    thumbnailFormat: file.thumbnailFormat,
    lastEditedAt: file.lastEditedAt,
  });
}
