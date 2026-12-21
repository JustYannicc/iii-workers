// Which file a path names. The vault compares paths as most disks do, in Unicode NFC and ignoring
// case, so `note.md` and `Note.md` are one file to it: one identity. The device keeps everything by
// identity and reads each file's spelling from its own files when it needs one, so a file renamed
// here only in case is the same file. Two files here with one identity (a clash) cannot sync, and
// neither is pushed, written or put aside until one goes.

import type { SyncState } from "./types.ts";

/**
 * A path's identity: as the vault compares it, Unicode NFC and lowercase. Composed again after
 * lowercasing, since a lowercase letter can have a composed form its capital lacks (`J̌` to `ǰ`), so
 * an identity is its own identity.
 */
export const same = (path: string) =>
  path.normalize("NFC").toLowerCase().normalize("NFC");

export interface LocalIndex {
  /** Each identity of a file here, by the one file's own spelling; clashing identities left out. */
  readonly here: ReadonlyMap<string, string>;
  /** Identities two or more files here share, with their spellings. */
  readonly clashing: ReadonlyMap<string, readonly string[]>;
}

/** The files listed here, by identity. */
export const localIndex = (listed: readonly string[]): LocalIndex => {
  const byIdentity = new Map<string, string[]>();
  for (const path of listed) {
    byIdentity.set(same(path), [...(byIdentity.get(same(path)) ?? []), path]);
  }
  const here = new Map<string, string>();
  const clashing = new Map<string, readonly string[]>();
  for (const [identity, paths] of byIdentity) {
    const [only] = paths;
    if (paths.length === 1 && only !== undefined) {
      here.set(identity, only);
    } else {
      clashing.set(identity, paths);
    }
  }
  return { clashing, here };
};

/** The spelling of the file here with this identity, if there is one file. */
export const spelledHere = (index: LocalIndex, identity: string) =>
  index.here.get(identity);

/** Whether two or more files here share this identity. */
export const clashes = (index: LocalIndex, identity: string) =>
  index.clashing.has(identity);

/**
 * Keys a record by identity. Entries whose keys name one identity are all dropped and their
 * identity returned, since nothing tells which one is right.
 */
const rekeyed = <V>(record: Readonly<Record<string, V>>) => {
  const groups = new Map<string, V[]>();
  for (const [key, value] of Object.entries(record)) {
    groups.set(same(key), [...(groups.get(same(key)) ?? []), value]);
  }
  const kept: Record<string, V> = {};
  const doubled: string[] = [];
  for (const [identity, values] of groups) {
    const [only] = values;
    if (values.length === 1 && only !== undefined) {
      kept[identity] = only;
    } else {
      doubled.push(identity);
    }
  }
  return { doubled, kept };
};

/**
 * A state as an earlier version may have kept it, by spelling, keyed by identity. A file it kept
 * under two spellings loses both baselines and is checked against the vault's tree again: with no
 * baseline, what differs here meets the vault as a conflict, never an overwrite.
 */
export const byIdentity = (state: SyncState): SyncState => {
  const files = rekeyed(state.files);
  const frozen = rekeyed(state.frozen);
  const refused = rekeyed(state.refused);
  const applying = rekeyed(state.applying);
  return {
    ...state,
    applying: applying.kept,
    files: files.kept,
    frozen: frozen.kept,
    recheck: [
      ...new Set([
        ...state.recheck.map(same),
        ...files.doubled,
        ...frozen.doubled,
        ...applying.doubled,
      ]),
    ],
    refused: refused.kept,
  };
};
