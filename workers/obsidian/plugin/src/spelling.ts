// Which file a path names. The vault compares paths as most disks do, in Unicode NFC and ignoring
// case, so `note.md` and `Note.md` are one file to it: one identity. The device keeps everything by
// identity and reads each file's spelling from its own files when it needs one, so a file renamed
// here only in case is the same file. Two files here with one identity (a clash) cannot sync, and
// neither is pushed, written or put aside until one goes.

/** A path's identity: as the vault compares it, Unicode NFC and lowercase. */
export const same = (path: string) => path.normalize("NFC").toLowerCase();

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
