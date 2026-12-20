// Bringing the vault's changes to the device. A file that still matches its baseline takes the
// vault's version; one changed here is left for the push. Nothing is ever deleted here (a file the
// vault deleted goes to Obsidian's trash, only while it is what the device last saw), and a write
// happens only while the file is still what the device last saw. Each write or trash is recorded
// before it is made, and every file a pull touches stays on the recheck list until the pull's
// revision is saved, so a pull cut short anywhere leaves nothing missing and nothing mistaken for
// an edit here.
import { blobId } from "./bytes.ts";
import { clashes, localIndex, same, spelledHere } from "./spelling.ts";
import type { LocalIndex } from "./spelling.ts";
import { inOrder, withKey } from "./steps.ts";
import { allPages, download, including, treeAt } from "./transfer.ts";
import type { Change } from "./transfer.ts";
import type { Core } from "./types.ts";

/**
 * The changes of one pull by identity. A file deleted under one spelling and added under another
 * is named twice; the vault holds one file per identity, so the one that is there wins.
 */
const byIdentity = (changes: readonly Change[]) => {
  const out = new Map<string, Change>();
  for (const change of changes) {
    const before = out.get(same(change.path));
    if (before === undefined || before.blob === null) {
      out.set(same(change.path), change);
    }
  }
  return out;
};

export const createPull = (core: Core) => {
  const { device, remote, vault } = core;

  /** The file here with this identity: its spelling and blob, both undefined when there is none. */
  const fileHere = async (index: LocalIndex, identity: string) => {
    const path = spelledHere(index, identity);
    const bytes = path === undefined ? undefined : await vault.read(path);
    return {
      blob: bytes === undefined ? undefined : await blobId(bytes),
      path,
    };
  };

  /**
   * Agrees with the vault that the file is `blob` (null: no file) at `revision`; when `thawed`, its
   * conflict stops waiting in the same save, so the two never part.
   */
  const agree = async (
    identity: string,
    blob: string | null,
    revision: string,
    thawed = false
  ) => {
    const state = core.state();
    await core.save({
      ...state,
      files: withKey(
        state.files,
        identity,
        blob === null ? undefined : { at: revision, blob }
      ),
      frozen: thawed
        ? withKey(state.frozen, identity, undefined)
        : state.frozen,
    });
  };

  /**
   * Makes the vault's version (`blob` at `revision`, `remotePath` its spelling there) the file here,
   * which is `here` and unchanged since its baseline. Recorded before it is made; false when the
   * file moved on meanwhile.
   */
  const apply = async (
    identity: string,
    here: {
      readonly path: string | undefined;
      readonly blob: string | undefined;
    },
    remotePath: string,
    blob: string | null,
    revision: string,
    thawed = false
  ) => {
    const before = core.state();
    await core.save({
      ...before,
      applying: withKey(before.applying, identity, {
        at: revision,
        target: blob,
      }),
    });
    let done = true;
    if (blob !== null) {
      const bytes = await download(remote, remotePath, revision);
      done = await vault.write(here.path ?? remotePath, bytes, here.blob);
    } else if (here.path !== undefined && here.blob !== undefined) {
      done = await vault.trash(here.path, here.blob);
    }
    const after = core.state();
    await core.save({
      ...after,
      applying: withKey(after.applying, identity, undefined),
      files: done
        ? withKey(
            after.files,
            identity,
            blob === null ? undefined : { at: revision, blob }
          )
        : after.files,
      frozen:
        done && thawed
          ? withKey(after.frozen, identity, undefined)
          : after.frozen,
    });
    return done;
  };

  /**
   * Writes and trashes a run cut short was making. A file that became what it was meant to is
   * agreed on, and when it was taking a resolved conflict's resolution (the only write made to a
   * file whose conflict waits), the conflict stops waiting; any other keeps its baseline and its
   * conflict. Either way it is checked again on the next pull.
   */
  const settleApplying = async (index: LocalIndex) => {
    const left = Object.entries(core.state().applying);
    if (left.length === 0) {
      return;
    }
    const found = await inOrder(left, async ([identity, entry]) => {
      const here = clashes(index, identity)
        ? undefined
        : await fileHere(index, identity);
      return {
        ...entry,
        became: here !== undefined && (here.blob ?? null) === entry.target,
        identity,
      };
    });
    const state = core.state();
    let { files, frozen } = state;
    for (const { at, became, identity, target } of found) {
      if (became) {
        files = withKey(
          files,
          identity,
          target === null ? undefined : { at, blob: target }
        );
        frozen = withKey(frozen, identity, undefined);
      }
    }
    await core.save({
      ...state,
      applying: {},
      files,
      frozen,
      recheck: including(
        state.recheck,
        ...found.map(({ identity }) => identity)
      ),
    });
  };

  /**
   * Takes the vault's version of a file the device has not changed (`found`: the vault's file at
   * `revision`, none when it has no such file). False when the device has changed it.
   */
  const take = async (
    index: LocalIndex,
    identity: string,
    found: Change | undefined,
    revision: string
  ) => {
    const here = await fileHere(index, identity);
    const blob = found?.blob ?? null;
    if (here.blob === (blob ?? undefined)) {
      await agree(identity, blob, revision);
      return true;
    }
    if (here.blob !== core.state().files[identity]?.blob) {
      return false;
    }
    return await apply(identity, here, found?.path ?? identity, blob, revision);
  };

  /**
   * Brings every unchanged file to the vault's current revision: what changed since the last pull,
   * and every file waiting to be checked, compared with the vault's tree at that revision. Files
   * waiting as a conflict, or with two files here, wait on.
   */
  const pullAll = async () => {
    const pages = await allPages(remote, device.id, core.state().head);
    if (pages.head === null) {
      return 0;
    }
    const { head } = pages;
    const index = localIndex(vault.list());
    const changed = byIdentity(pages.changes);
    await core.save({
      ...core.state(),
      recheck: including(core.state().recheck, ...changed.keys()),
    });
    const { frozen, recheck } = core.state();
    const settling = recheck.filter(
      (identity) => frozen[identity] === undefined && !clashes(index, identity)
    );
    const tree = settling.some((identity) => !changed.has(identity))
      ? await treeAt(remote, device.id, head)
      : new Map<string, Change>();
    const taken = await inOrder(settling, async (identity) => {
      const found = changed.get(identity) ?? tree.get(identity);
      return { identity, ok: await take(index, identity, found, head) };
    });
    const settled = new Set(
      taken.filter(({ ok }) => ok).map(({ identity }) => identity)
    );
    await core.save({
      ...core.state(),
      head,
      recheck: core
        .state()
        .recheck.filter((identity) => !settled.has(identity)),
    });
    return settled.size;
  };

  /**
   * Frozen files whose conflict a person resolved. A file still as it was sent takes the
   * resolution (the device's version is in the vault's history, a parent of the resolution); a
   * file edited here since is agreed to be at the sent commit, so the edit is pushed on top of the
   * resolution, never replaced by it. One with two files here waits until one goes.
   */
  const thaw = async (index: LocalIndex) => {
    const frozen = Object.entries(core.state().frozen);
    if (frozen.length === 0) {
      return;
    }
    const listed = await remote.conflicts();
    const waiting = new Set(listed.conflicts.map(({ conflict }) => conflict));
    const { head } = await remote.changes({
      device: device.id,
      limit: 1,
      since: core.state().head,
    });
    const resolved = frozen.filter(
      ([identity, entry]) =>
        !waiting.has(entry.conflict) && !clashes(index, identity)
    );
    if (head === null || resolved.length === 0) {
      return;
    }
    const tree = await treeAt(remote, device.id, head);
    await inOrder(resolved, async ([identity, entry]) => {
      const here = await fileHere(index, identity);
      if (here.blob !== (entry.blob ?? undefined)) {
        await agree(identity, entry.blob, entry.commit, true);
        return;
      }
      const found = tree.get(identity);
      const blob = found?.blob ?? null;
      if (here.blob === (blob ?? undefined)) {
        await agree(identity, blob, head, true);
        return;
      }
      await apply(identity, here, found?.path ?? identity, blob, head, true);
    });
  };

  return { pullAll, settleApplying, thaw };
};
