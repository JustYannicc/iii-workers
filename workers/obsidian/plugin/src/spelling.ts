// Which file a path names. The vault compares paths as most disks do, in Unicode NFC and ignoring
// case, so `note.md` and `Note.md` are one file to it. Here they can be two files (a clash, which
// neither side can sync until one goes) or one file renamed only in case (bookkeeping here, never a
// delete and an add for the vault).
import { withKey } from "./steps.ts";
import type { SyncState } from "./types.ts";

/** A path as the vault compares it: Unicode NFC and lowercase. */
export const same = (path: string) => path.normalize("NFC").toLowerCase();

export interface LocalIndex {
  /** Every file here, by its own spelling. */
  readonly listed: ReadonlySet<string>;
  /** The device's spelling of each identity: the one file here, else the one it last agreed on. */
  readonly spelling: ReadonlyMap<string, string>;
  /** Identities two or more files here share. */
  readonly clashing: ReadonlySet<string>;
}

/** The files listed here, and the paths the device has baselines for, by identity. */
export const localIndex = (
  listed: readonly string[],
  known: readonly string[]
): LocalIndex => {
  const byIdentity = new Map<string, string[]>();
  for (const path of listed) {
    byIdentity.set(same(path), [...(byIdentity.get(same(path)) ?? []), path]);
  }
  const spelling = new Map(known.map((path) => [same(path), path] as const));
  const clashing = new Set<string>();
  for (const [identity, paths] of byIdentity) {
    const [only] = paths;
    if (paths.length === 1 && only !== undefined) {
      spelling.set(identity, only);
    } else {
      clashing.add(identity);
    }
  }
  return { clashing, listed: new Set(listed), spelling };
};

/** The device's spelling of a path the vault names. */
export const localPath = (index: LocalIndex, path: string) =>
  index.spelling.get(same(path)) ?? path;

/** Whether a path names a file two files here share. */
export const clashes = (index: LocalIndex, path: string) =>
  index.clashing.has(same(path));

/** The one file here a path names under another spelling, when the path itself is gone. */
const renamedTo = (index: LocalIndex, path: string) => {
  if (index.listed.has(path) || clashes(index, path)) {
    return;
  }
  const here = index.spelling.get(same(path));
  return here === undefined || here === path || !index.listed.has(here)
    ? undefined
    : here;
};

const moved = <V>(record: Readonly<Record<string, V>>, index: LocalIndex) => {
  let out = record;
  for (const [path, value] of Object.entries(record)) {
    const to = renamedTo(index, path);
    if (to !== undefined && !(to in out)) {
      out = withKey(withKey(out, path, undefined), to, value);
    }
  }
  return out;
};

/**
 * The state with each path renamed here only in case (or Unicode form) moved to its new spelling:
 * its baseline, its waiting conflict, its place on the recheck list and its refusal. The same
 * state, unchanged, when nothing was renamed.
 */
export const followRenames = (
  state: SyncState,
  index: LocalIndex
): SyncState => {
  const keys = [
    ...Object.keys(state.files),
    ...Object.keys(state.frozen),
    ...Object.keys(state.refused),
    ...state.recheck,
  ];
  if (!keys.some((path) => renamedTo(index, path) !== undefined)) {
    return state;
  }
  return {
    ...state,
    files: moved(state.files, index),
    frozen: moved(state.frozen, index),
    recheck: [
      ...new Set(state.recheck.map((path) => renamedTo(index, path) ?? path)),
    ],
    refused: moved(state.refused, index),
  };
};
