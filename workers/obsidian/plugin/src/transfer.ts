// Moving files and answers between the device and the vault: whole files in parts, every page of a
// pull against one revision, pushes cut to a size one call can carry, and a push's answer settled
// into the device's state.
import { fromBase64 } from "./bytes.ts";
import { withKey } from "./steps.ts";
import type { Landing, Pending, Remote, SyncState } from "./types.ts";

export const PART = 4_194_304;
/** One push carries at most this many files, and this many bytes once base64 makes them a third larger. */
const PUSH_FILES = 100;
const PUSH_ENCODED_BYTES = 12_582_912;

/** A path as the vault compares it: Unicode NFC and lowercase, as most disks do. */
export const same = (path: string) => path.normalize("NFC").toLowerCase();

/** How many bytes a file takes in a push, base64 being the worst case. */
const encoded = (size: number) => Math.ceil(size / 3) * 4;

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
  return changes.some(
    (change) => same(change.path) === same(path) && change.blob !== null
  );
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

/** Splits files into pushes no larger than one call can carry, by their size as sent. */
export const chunks = <T extends { readonly size: number }>(
  edits: readonly T[]
) => {
  const out: T[][] = [];
  let current: T[] = [];
  let size = 0;
  for (const edit of edits) {
    const bytes = encoded(edit.size);
    if (
      current.length > 0 &&
      (current.length >= PUSH_FILES || size + bytes > PUSH_ENCODED_BYTES)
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

/** The largest file a push can carry once it is base64. */
export const MAX_PUSH_FILE = Math.floor((PUSH_ENCODED_BYTES / 4) * 3);

/**
 * Settles a push's answer into the state. What landed is agreed on at the operation's own commit,
 * which holds exactly what the device sent: a merge may have changed the file further, and the next
 * pull brings that. What conflicted waits, remembering what was sent and as which commit.
 */
export const settle = (
  state: SyncState,
  pending: Pending,
  landing: Landing
): SyncState => {
  if (landing.conflict !== null) {
    // Only the paths both sides changed wait; the rest of the push stays changed here and goes
    // again on the next run. The vault names paths as it spells them, which may differ in case.
    let { frozen } = state;
    for (const conflicted of landing.conflict.paths) {
      const sent = Object.entries(pending.sent).find(
        ([path]) => same(path) === same(conflicted)
      );
      if (sent !== undefined) {
        frozen = withKey(frozen, sent[0], {
          blob: sent[1],
          commit: landing.commit,
          conflict: landing.conflict.conflict,
        });
      }
    }
    return { ...state, frozen, pending: null };
  }
  let { behind, files } = state;
  for (const [path, blob] of Object.entries(pending.sent)) {
    files = withKey(
      files,
      path,
      blob === null ? undefined : { at: landing.commit, blob }
    );
    behind = withKey(behind, path, undefined);
  }
  return { ...state, behind, files, pending: null };
};
