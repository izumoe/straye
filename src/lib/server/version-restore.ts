import type { LibraryCopy } from "@straye/doc";
import {
  isManifest,
  isSnapshot,
  type MainEntry,
  type NodeData,
  type Page,
  type PageSnapshot,
  refreshShell,
  type ShellDoc,
  splitSnapshot,
  type TextStyleDef,
  type Token,
  type VersionManifest,
} from "@straye/doc";

// Restoring a version of a file, on the server (convex/docOps.ts restore): the person's browser holds one page,
// so it can't make the whole file match a version itself. A "Before restore" version is
// saved first, so the restore itself can be undone from version history. Then the shell takes the version's pages,
// tokens, libraries and mains, and each page takes its nodes, one page at a time.
//
// A version is either a manifest (format 2, version-manifest.ts), whose pages are read one at a time, or a
// whole-file snapshot (format 1) saved before the file was stored per page, split here into pages
// (packages/doc splitSnapshot). A format 1 snapshot is read whole, so one too big for the server's memory is refused
// with a plain reason rather than failing part way.

/** The biggest whole-file snapshot restored on the server: it is held parsed, and split, at once. */
export const MAX_SNAPSHOT_BYTES = 32 * 1024 * 1024;

export class RestoreRefused extends Error {}

export type RestoreResult = {
  /** The pages restored, in order. */
  pages: string[];
  /** Pages the version lists whose snapshot is gone from storage, left as they are. */
  missing: string[];
  /** The "Before restore" version, to go back to. */
  before: { versionId: string; key: string; createdAt: number } | null;
};

export type ShellParts = {
  pages: Page[];
  tokens: Token[];
  libraries?: LibraryCopy[];
  textStyles?: TextStyleDef[];
  mains: Record<string, MainEntry>;
};

export type RestoreDeps = {
  /** The stored version: its size and format (R2 metadata) and a reader for its body. */
  read(key: string): Promise<{ size: number; manifest: boolean; json(): Promise<unknown> } | null>;
  /** A page snapshot a manifest names. */
  readPage(key: string): Promise<PageSnapshot | null>;
  /** Saves the file as it is now as "Before restore". */
  saveBefore(): Promise<RestoreResult["before"]>;
  /** Gives the shell the version's pages, tokens, libraries and mains. */
  restoreShell(parts: ShellParts): Promise<void>;
  /** Gives one page's room the version's nodes for it. */
  restorePage(pageId: string, nodes: NodeData[]): Promise<void>;
};

const megabytes = (bytes: number) => `${Math.round(bytes / 1024 / 1024)} MB`;

/** Restores the version at `key`, page by page. Throws RestoreRefused with a reason a person can read. */
export async function restoreVersion(key: string, deps: RestoreDeps): Promise<RestoreResult> {
  const stored = await deps.read(key);
  if (!stored) throw new RestoreRefused("That version is gone.");
  if (stored.manifest) {
    const manifest = await stored.json();
    if (!isManifest(manifest)) throw new RestoreRefused("That version couldn't be read.");
    return restoreManifest(manifest, deps);
  }
  if (stored.size > MAX_SNAPSHOT_BYTES)
    throw new RestoreRefused(
      `This version is from before the file was stored page by page, and at ${megabytes(stored.size)} it is too big to restore on the server (the limit is ${megabytes(MAX_SNAPSHOT_BYTES)}). Restore a newer version, or ask for help restoring this one.`,
    );
  const snapshot = await stored.json();
  if (!isSnapshot(snapshot)) throw new RestoreRefused("That version couldn't be read.");
  const split = splitSnapshot(snapshot);
  const before = await deps.saveBefore();
  await deps.restoreShell({
    pages: split.shell.pages,
    tokens: split.shell.tokens,
    ...(split.shell.libraries ? { libraries: split.shell.libraries } : {}),
    ...(split.shell.textStyles ? { textStyles: split.shell.textStyles } : {}),
    mains: split.shell.mains,
  });
  const pages: string[] = [];
  for (const page of snapshot.pages) {
    const part = split.pages.get(page.id);
    await deps.restorePage(page.id, part?.nodes ?? []);
    // Let go of each page's nodes once its room has them.
    split.pages.delete(page.id);
    pages.push(page.id);
  }
  return { pages, missing: [], before };
}

async function restoreManifest(manifest: VersionManifest, deps: RestoreDeps): Promise<RestoreResult> {
  const before = await deps.saveBefore();
  await deps.restoreShell({
    pages: manifest.pages,
    tokens: manifest.tokens,
    ...(manifest.libraries ? { libraries: manifest.libraries } : {}),
    ...(manifest.textStyles ? { textStyles: manifest.textStyles } : {}),
    mains: manifest.mains,
  });
  const pages: string[] = [];
  const missing: string[] = [];
  for (const page of manifest.pages) {
    const key = manifest.pageKeys[page.id];
    const snapshot = key ? await deps.readPage(key) : null;
    if (!snapshot || snapshot.pageId !== page.id) {
      missing.push(page.id);
      continue;
    }
    await deps.restorePage(page.id, snapshot.nodes);
    pages.push(page.id);
  }
  return { pages, missing, before };
}

/**
 * The shell's half of a restore: its pages, tokens, libraries and mains become the version's, as one change in
 * `origin`. The token rename log stays as it is: every page restored takes the version's names with a mark past the
 * log, and pages the version lacks leave the file. Page meta is left for each page's room to publish again.
 */
export function restoreShellParts(shell: ShellDoc, parts: ShellParts, origin: unknown): void {
  refreshShell(
    shell,
    {
      format: 2,
      pages: parts.pages,
      tokens: parts.tokens,
      ...(parts.libraries ? { libraries: parts.libraries } : {}),
      ...(parts.textStyles ? { textStyles: parts.textStyles } : {}),
      mains: parts.mains,
      renames: shell.renames(),
    },
    origin,
  );
}
