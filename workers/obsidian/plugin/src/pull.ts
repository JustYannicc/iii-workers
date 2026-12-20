// Bringing the vault's changes to the device. A file that still matches its baseline takes the
// vault's version; one changed here is left for the push. Nothing is ever deleted here (a file the
// vault deleted goes to Obsidian's trash, only while it is what the device last saw), and a write
// happens only while the file is still what the device last saw. Every path a pull touches stays on
// the recheck list until the pull's revision is saved, so a pull cut short leaves nothing behind.
import { blobId } from "./bytes.ts";
import {
  clashes,
  followRenames,
  localIndex,
  localPath,
  same,
} from "./spelling.ts";
import { inOrder, withKey } from "./steps.ts";
import { allPages, download, including, treeAt } from "./transfer.ts";
import type { Change } from "./transfer.ts";
import type { Core } from "./types.ts";

const blobOf = async (bytes: Uint8Array | undefined) =>
  bytes === undefined ? undefined : await blobId(bytes);

export const createPull = (core: Core) => {
  const { device, remote, vault } = core;

  /** Agrees with the vault that `path` is `blob` (null: no file) at `revision`. */
  const agree = async (path: string, blob: string | null, revision: string) => {
    const state = core.state();
    await core.save({
      ...state,
      files: withKey(
        state.files,
        path,
        blob === null ? undefined : { at: revision, blob }
      ),
    });
  };

  /** The file index here, with every rename made here only in case followed in the state. */
  const indexHere = async () => {
    const index = localIndex(vault.list(), Object.keys(core.state().files));
    const followed = followRenames(core.state(), index);
    if (followed !== core.state()) {
      await core.save(followed);
    }
    return index;
  };

  /**
   * Takes the vault's version (`blob` at `revision`, read by the vault's spelling) of a path the
   * device has not changed. False when the device has, or changed it while the download ran.
   */
  const take = async (
    path: string,
    remotePath: string,
    blob: string | null,
    revision: string
  ) => {
    const localBlob = await blobOf(await vault.read(path));
    if (localBlob === (blob ?? undefined)) {
      await agree(path, blob, revision);
      return true;
    }
    const unchangedHere = localBlob === core.state().files[path]?.blob;
    const taken =
      unchangedHere &&
      (blob === null
        ? localBlob === undefined || (await vault.trash(path, localBlob))
        : await vault.write(
            path,
            await download(remote, remotePath, revision),
            localBlob
          ));
    if (taken) {
      await agree(path, blob, revision);
    }
    return taken;
  };

  /**
   * Brings every unchanged file to the vault's current revision: what changed since the last pull,
   * and every path waiting to be checked, compared with the vault's tree at that revision. Paths
   * waiting as a conflict, or named by two files here, wait on.
   */
  const pullAll = async () => {
    const pages = await allPages(remote, device.id, core.state().head);
    if (pages.head === null) {
      return 0;
    }
    const { head } = pages;
    const index = await indexHere();
    const changed = new Map(
      pages.changes.map((change) => [same(change.path), change] as const)
    );
    await core.save({
      ...core.state(),
      recheck: including(
        core.state().recheck,
        ...pages.changes.map(({ path }) => localPath(index, path))
      ),
    });
    const { frozen, recheck } = core.state();
    const settling = recheck.filter(
      (path) => frozen[path] === undefined && !clashes(index, path)
    );
    const tree = settling.some((path) => !changed.has(same(path)))
      ? await treeAt(remote, device.id, head)
      : new Map<string, Change>();
    const taken = await inOrder(settling, async (path) => {
      const found = changed.get(same(path)) ?? tree.get(same(path));
      const ok = await take(
        path,
        found?.path ?? path,
        found?.blob ?? null,
        head
      );
      return { ok, path };
    });
    const settled = new Set(
      taken.filter(({ ok }) => ok).map(({ path }) => path)
    );
    await core.save({
      ...core.state(),
      head,
      recheck: core.state().recheck.filter((path) => !settled.has(path)),
    });
    return settled.size;
  };

  /**
   * Frozen paths whose conflict a person resolved. A file still as it was sent takes the
   * resolution (the device's version is in the vault's history, a parent of the resolution); a
   * file edited here since is agreed to be at the sent commit, so the edit is pushed on top of the
   * resolution, never replaced by it.
   */
  const thaw = async () => {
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
    const resolved = frozen.filter(([, entry]) => !waiting.has(entry.conflict));
    if (head === null || resolved.length === 0) {
      return;
    }
    const tree = await treeAt(remote, device.id, head);
    await inOrder(resolved, async ([path, entry]) => {
      const localBlob = await blobOf(await vault.read(path));
      if (localBlob === (entry.blob ?? undefined)) {
        const found = tree.get(same(path));
        const bytes =
          found === undefined
            ? undefined
            : await download(remote, found.path, head);
        const replaced =
          bytes === undefined
            ? localBlob === undefined || (await vault.trash(path, localBlob))
            : await vault.write(path, bytes, localBlob);
        if (!replaced) {
          return;
        }
        await agree(
          path,
          bytes === undefined ? null : await blobId(bytes),
          head
        );
      } else {
        await agree(path, entry.blob, entry.commit);
      }
      const state = core.state();
      await core.save({
        ...state,
        frozen: withKey(state.frozen, path, undefined),
      });
    });
  };

  return { indexHere, pullAll, thaw };
};
