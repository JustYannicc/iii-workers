// Moving files and answers between the device and the vault: whole files in parts, every page of a
// pull against one revision, pushes cut to a size one call should carry, and a push's answer
// settled into the device's state.
import { fromBase64 } from "./bytes.ts";
import { withKey } from "./steps.ts";
import type { Landing, Pending, Remote, SyncState } from "./types.ts";

export const PART = 4_194_304;
/** One push carries at most this many files and bytes; a first sync of a large vault is several. */
const PUSH_FILES = 100;
const PUSH_BYTES = 8_388_608;

interface Change {
  readonly path: string;
  readonly blob: string | null;
}

/**
 * Every file that changed since `since`, read page by page against the revision the first page
 * named, so changes landing meanwhile wait for the next pull instead of shifting the pages.
 */
export const allPages = async (
  remote: Remote,
  device: string,
  since: string | null,
  cursor = 0,
  to?: string,
  found: Change[] = []
): Promise<{
  readonly head: string | null;
  readonly changes: readonly Change[];
}> => {
  const input = cursor === 0 ? { device, since } : { cursor, device, since };
  const page = await remote.changes(
    to === undefined ? input : { ...input, to }
  );
  found.push(...page.changes);
  if (page.head === null || page.next === null) {
    return { changes: found, head: page.head };
  }
  return await allPages(remote, device, since, page.next, page.head, found);
};

/** Whether `path` is a file of the vault at `revision`, from the listing of everything there. */
export const presentAt = async (
  remote: Remote,
  device: string,
  path: string,
  revision: string
) => {
  const { changes } = await allPages(remote, device, null, 0, revision);
  return changes.some((change) => change.path === path && change.blob !== null);
};

const parts = async (
  remote: Remote,
  path: string,
  revision: string,
  into: Uint8Array,
  offset: number | null
): Promise<Uint8Array> => {
  if (offset === null) {
    return into;
  }
  const part = await remote.read({ length: PART, offset, path, revision });
  into.set(fromBase64(part.data), offset);
  return await parts(remote, path, revision, into, part.next);
};

/** A file's whole bytes at a revision, in parts. */
export const download = async (
  remote: Remote,
  path: string,
  revision: string
) => {
  const first = await remote.read({ length: PART, path, revision });
  if (first.encoding === "utf-8") {
    return new TextEncoder().encode(first.data);
  }
  const bytes = new Uint8Array(first.size);
  bytes.set(fromBase64(first.data), 0);
  return await parts(remote, path, revision, bytes, first.next);
};

/** Splits edits into pushes no larger than one call should carry. */
export const chunks = <T extends { readonly bytes: Uint8Array | null }>(
  edits: readonly T[]
) => {
  const out: T[][] = [];
  let current: T[] = [];
  let size = 0;
  for (const edit of edits) {
    const bytes = edit.bytes?.length ?? 0;
    if (
      current.length > 0 &&
      (current.length >= PUSH_FILES || size + bytes > PUSH_BYTES)
    ) {
      out.push(current);
      current = [];
      size = 0;
    }
    current.push(edit);
    size += bytes;
  }
  if (current.length > 0) {
    out.push(current);
  }
  return out;
};

/** Settles a push's answer into the state: what landed is agreed on, what conflicted is frozen. */
export const settle = (
  state: SyncState,
  pending: Pending,
  landing: Landing
): SyncState => {
  if (landing.conflict !== null) {
    // Only the paths both sides changed wait; the rest of the push stays changed here and goes
    // again on the next run.
    let { frozen } = state;
    for (const path of landing.conflict.paths) {
      if (path in pending.sent) {
        frozen = withKey(frozen, path, landing.conflict.conflict);
      }
    }
    return { ...state, frozen, pending: null };
  }
  let { files } = state;
  for (const [path, blob] of Object.entries(pending.sent)) {
    files = withKey(
      files,
      path,
      blob === null ? undefined : { at: landing.head, blob }
    );
  }
  return { ...state, files, pending: null };
};
