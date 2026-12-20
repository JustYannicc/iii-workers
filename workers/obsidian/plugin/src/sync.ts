// One sync of a device with the vault on the engine. The files on the device are the queue: a file
// whose blob differs from its baseline was edited here and is pushed on the revision it was edited
// on; a file that still matches its baseline takes whatever the vault has. Nothing is ever deleted
// here (a file the vault deleted goes to Obsidian's trash, only while it is what the device last
// saw), a write only happens while the file is still what the device last saw, and a path that
// could not be settled is compared with the vault's own tree until it is.
import { blobId } from "./bytes.ts";
import { inOrder, withKey } from "./steps.ts";
import {
  MAX_PUSH_FILE,
  allPages,
  chunks,
  download,
  including,
  same,
  settle,
  toWire,
  treeAt,
} from "./transfer.ts";
import { emptyState } from "./types.ts";
import type {
  LocalVault,
  Pending,
  Remote,
  StateStore,
  SyncState,
} from "./types.ts";

export interface Device {
  readonly id: string;
  readonly name: string;
}

export interface SyncOptions {
  readonly device: Device;
  readonly remote: Remote;
  readonly vault: LocalVault;
  readonly store: StateStore;
  /** Files above this many bytes stay on the device; never more than one push can carry. */
  readonly maxFileBytes: number;
  /** A fresh operation id; random in the plugin. */
  readonly operation: () => string;
}

export interface SyncReport {
  readonly head: string | null;
  readonly pulled: number;
  readonly pushed: number;
  readonly conflicts: readonly string[];
  /** Files that stay on the device: too large, or named like another file but for case. */
  readonly skipped: readonly string[];
}

const blobOf = async (bytes: Uint8Array | undefined) =>
  bytes === undefined ? undefined : await blobId(bytes);

export const createSync = (options: SyncOptions) => {
  const { device, remote, store, vault } = options;
  const maxFileBytes = Math.min(options.maxFileBytes, MAX_PUSH_FILE);
  let state: SyncState = emptyState;
  const save = async (next: SyncState) => {
    state = next;
    await store.save(next);
  };
  const agree = async (path: string, blob: string | null, revision: string) => {
    await save({
      ...state,
      files: withKey(
        state.files,
        path,
        blob === null ? undefined : { at: revision, blob }
      ),
      recheck: state.recheck.filter((other) => other !== path),
    });
  };

  /** The device's own spelling of each path, by `same` spelling, built once per pull. */
  const spellings = () =>
    new Map(
      [...Object.keys(state.files), ...vault.list()].map(
        (path) => [same(path), path] as const
      )
    );

  /**
   * Takes the vault's version (`blob` at `revision`, read by the vault's spelling) of a path the
   * device has not changed. False when the device has, or changed it while the download ran: then
   * the path is checked again on the next pull.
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
    const unchangedHere = localBlob === state.files[path]?.blob;
    const taken =
      unchangedHere &&
      (blob === null
        ? localBlob === undefined || (await vault.trash(path, localBlob))
        : await vault.write(
            path,
            await download(remote, remotePath, revision),
            localBlob
          ));
    if (!taken) {
      await save({ ...state, recheck: including(state.recheck, path) });
      return false;
    }
    await agree(path, blob, revision);
    return true;
  };

  /**
   * Brings every unchanged file to the vault's current revision: what changed since the last pull,
   * and every path waiting to be checked, compared with the vault's tree at that revision.
   */
  const pullAll = async () => {
    const pages = await allPages(remote, device.id, state.head);
    if (pages.head === null) {
      return 0;
    }
    const { head } = pages;
    const changed = new Set(pages.changes.map(({ path }) => same(path)));
    const local = spellings();
    const fresh = await inOrder(pages.changes, async (change) => {
      const path = local.get(same(change.path)) ?? change.path;
      return (
        state.frozen[path] === undefined &&
        (await take(path, change.path, change.blob, head))
      );
    });
    const waiting = state.recheck.filter(
      (path) => state.frozen[path] === undefined && !changed.has(same(path))
    );
    const tree =
      waiting.length === 0
        ? new Map<
            string,
            { readonly path: string; readonly blob: string | null }
          >()
        : await treeAt(remote, device.id, head);
    const checked = await inOrder(waiting, async (path) => {
      const found = tree.get(same(path));
      return await take(path, found?.path ?? path, found?.blob ?? null, head);
    });
    await save({ ...state, head });
    return [...fresh, ...checked].filter(Boolean).length;
  };

  /** Sends one push and settles its answer. Recorded as pending before it is sent. */
  const send = async (
    pending: Pending,
    edits: readonly ReturnType<typeof toWire>[]
  ) => {
    await save({ ...state, pending });
    const landing = await remote.push({
      base: pending.base,
      device: device.id,
      edits: edits.map(({ content, encoding, path }) =>
        encoding === undefined ? { content, path } : { content, encoding, path }
      ),
      operation: pending.operation,
    });
    await save(settle(state, pending, landing));
    return landing;
  };

  /**
   * Files changed here on one revision, read now (so what is sent and recorded is what is on
   * disk), each as it will go over the wire, cut into pushes one call can carry. A file grown past
   * the limit since the scan stays here for now.
   */
  const pushGroup = async (base: string | null, paths: readonly string[]) => {
    const read = await inOrder(paths, async (path) => {
      const bytes = (await vault.read(path)) ?? null;
      return { blob: bytes === null ? null : await blobId(bytes), bytes, path };
    });
    const fits = read.filter(
      ({ bytes }) => bytes === null || bytes.length <= maxFileBytes
    );
    const wired = fits.map(({ blob, bytes, path }) => ({
      blob,
      wire: toWire(path, bytes),
    }));
    const parts = chunks(
      wired.map((item) => ({ ...item, size: item.wire.size }))
    );
    return await inOrder(parts, async (part) => ({
      count: part.length,
      landing: await send(
        {
          base,
          operation: options.operation(),
          sent: Object.fromEntries(
            part.map(({ blob, wire }) => [wire.path, blob])
          ),
        },
        part.map(({ wire }) => wire)
      ),
    }));
  };

  /** What changed here, grouped by the revision each change was made on, and what stays here. */
  const changedHere = async () => {
    const listed = vault.list();
    const bySpelling = new Map<string, string[]>();
    for (const path of listed) {
      bySpelling.set(same(path), [...(bySpelling.get(same(path)) ?? []), path]);
    }
    // Two files here that differ only in case are one file to the vault: neither goes.
    const clashing = new Set(
      [...bySpelling.values()].filter((all) => all.length > 1).flat()
    );
    const paths = [
      ...new Set([...listed, ...Object.keys(state.files)]),
    ].toSorted();
    const groups = new Map<string | null, string[]>();
    const skipped: string[] = [...clashing];
    await inOrder(paths, async (path) => {
      if (state.frozen[path] !== undefined || clashing.has(path)) {
        return;
      }
      const bytes = await vault.read(path);
      if (bytes !== undefined && bytes.length > maxFileBytes) {
        skipped.push(path);
        return;
      }
      const baseline = state.files[path];
      if ((await blobOf(bytes)) === baseline?.blob) {
        return;
      }
      // A file new here is a change to an empty start (null), so a note the vault also has meets
      // it as a conflict, never an overwrite.
      const base = baseline?.at ?? null;
      groups.set(base, [...(groups.get(base) ?? []), path]);
    });
    return { groups, skipped };
  };

  /** Pushes every file changed here, one operation per revision and per part one call can carry. */
  const pushAll = async () => {
    const { groups, skipped } = await changedHere();
    const perGroup = await inOrder(
      [...groups],
      async ([base, paths]) => await pushGroup(base, paths)
    );
    const landings = perGroup.flat();
    const conflicts = landings.flatMap(({ landing }) =>
      landing.conflict === null ? [] : [landing.conflict.conflict]
    );
    let pushed = 0;
    for (const { count, landing } of landings) {
      if (landing.status === "landed") {
        pushed += count;
      }
    }
    return { conflicts, pushed, skipped };
  };

  /**
   * A push whose answer was lost. Settled from the vault's record; when the vault does not know it
   * as landed or conflicted, sent again under the same id if the files are still what was sent,
   * so a push recorded but never landed lands once. Otherwise the files are simply changed here.
   */
  const recover = async () => {
    const { pending } = state;
    if (pending === null) {
      return;
    }
    const { landing } = await remote.status({ operation: pending.operation });
    if (landing !== null) {
      await save(settle(state, pending, landing));
      return;
    }
    const read = await inOrder(
      Object.entries(pending.sent),
      async ([path, blob]) => {
        const bytes = (await vault.read(path)) ?? null;
        return {
          same: (bytes === null ? null : await blobId(bytes)) === blob,
          wire: toWire(path, bytes),
        };
      }
    );
    await (read.every((item) => item.same)
      ? send(
          pending,
          read.map(({ wire }) => wire)
        )
      : save({ ...state, pending: null }));
  };

  /**
   * Frozen paths whose conflict a person resolved. A file still as it was sent takes the
   * resolution (the device's version is in the vault's history, a parent of the resolution); a
   * file edited here since is agreed to be at the sent commit, so the edit is pushed on top of the
   * resolution, never replaced by it.
   */
  const thaw = async () => {
    const frozen = Object.entries(state.frozen);
    if (frozen.length === 0) {
      return;
    }
    const listed = await remote.conflicts();
    const waiting = new Set(listed.conflicts.map(({ conflict }) => conflict));
    const { head } = await remote.changes({
      device: device.id,
      limit: 1,
      since: state.head,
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
        await save({
          ...state,
          files: withKey(
            state.files,
            path,
            entry.blob === null
              ? undefined
              : { at: entry.commit, blob: entry.blob }
          ),
        });
      }
      await save({ ...state, frozen: withKey(state.frozen, path, undefined) });
    });
  };

  /** One whole sync: recover, thaw, pull, push, then pull what the push merged. */
  const run = async (): Promise<SyncReport> => {
    state = { ...emptyState, ...(await store.load()) };
    await remote.hello({ device: device.id, name: device.name });
    await recover();
    await thaw();
    const first = await pullAll();
    const { conflicts, pushed, skipped } = await pushAll();
    const second = pushed > 0 ? await pullAll() : 0;
    return {
      conflicts,
      head: state.head,
      pulled: first + second,
      pushed,
      skipped,
    };
  };

  return { run, state: () => state };
};
