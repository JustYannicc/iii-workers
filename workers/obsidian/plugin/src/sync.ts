// One sync of a device with the vault on the engine. The files on the device are the queue: a file
// whose blob differs from its baseline was edited here and is pushed on the revision it was edited
// on; a file that still matches its baseline takes whatever the vault has. Nothing is ever deleted
// here (a file the vault deleted goes to Obsidian's trash, only while it is what the device last
// saw), a write only happens while the file is still what the device last saw, and a change the
// device could not take yet is remembered until it can.
import { asText, blobId, toBase64 } from "./bytes.ts";
import { inOrder, withKey } from "./steps.ts";
import {
  MAX_PUSH_FILE,
  allPages,
  chunks,
  download,
  presentAt,
  settle,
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
  readonly skipped: readonly string[];
}

/** A file changed here, found by a scan: its bytes are read again only when its push is sent. */
interface Changed {
  readonly path: string;
  readonly size: number;
}

const blobOf = async (bytes: Uint8Array | undefined) =>
  bytes === undefined ? undefined : await blobId(bytes);

const toWire = (path: string, bytes: Uint8Array | null) => {
  if (bytes === null) {
    return { content: null, path };
  }
  const text = asText(bytes);
  return text === null
    ? { content: toBase64(bytes), encoding: "base64" as const, path }
    : { content: text, path };
};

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
      behind: withKey(state.behind, path, undefined),
      files: withKey(
        state.files,
        path,
        blob === null ? undefined : { at: revision, blob }
      ),
    });
  };

  /**
   * Takes the vault's version of a path the device has not changed. False when the device has, or
   * changed it while the download ran: then the vault's version waits in `behind`.
   */
  const take = async (path: string, blob: string | null, revision: string) => {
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
            await download(remote, path, revision),
            localBlob
          ));
    if (!taken) {
      await save({
        ...state,
        behind: withKey(state.behind, path, { at: revision, blob }),
      });
      return false;
    }
    await agree(path, blob, revision);
    return true;
  };

  /** Brings every unchanged file to the vault's current revision, and retries what waited. */
  const pullAll = async () => {
    const pages = await allPages(remote, device.id, state.head);
    if (pages.head === null) {
      return 0;
    }
    const { head } = pages;
    const pulled = new Set(pages.changes.map(({ path }) => path));
    const waiting = Object.entries(state.behind).filter(
      ([path]) => !pulled.has(path)
    );
    const fresh = await inOrder(
      pages.changes,
      async (change) =>
        state.frozen[change.path] === undefined &&
        (await take(change.path, change.blob, head))
    );
    const retried = await inOrder(
      waiting,
      async ([path, change]) =>
        state.frozen[path] === undefined &&
        (await take(path, change.blob, change.at))
    );
    await save({ ...state, head });
    return [...fresh, ...retried].filter(Boolean).length;
  };

  /** Sends one push and settles its answer. Recorded as pending before it is sent. */
  const send = async (
    pending: Pending,
    bytes: ReadonlyMap<string, Uint8Array | null>
  ) => {
    await save({ ...state, pending });
    const landing = await remote.push({
      base: pending.base,
      device: device.id,
      edits: Object.keys(pending.sent).map((path) =>
        toWire(path, bytes.get(path) ?? null)
      ),
      operation: pending.operation,
    });
    await save(settle(state, pending, landing));
    return landing;
  };

  /** One push of files changed here, read now, so what is sent and recorded is what is on disk. */
  const pushGroup = async (base: string | null, files: readonly Changed[]) => {
    const bytes = new Map<string, Uint8Array | null>();
    const sent: Record<string, string | null> = {};
    await inOrder(files, async ({ path }) => {
      const now = (await vault.read(path)) ?? null;
      bytes.set(path, now);
      sent[path] = now === null ? null : await blobId(now);
    });
    return await send({ base, operation: options.operation(), sent }, bytes);
  };

  /** What changed here, grouped by the revision each change was made on, and what is too large. */
  const changedHere = async () => {
    const paths = [
      ...new Set([...vault.list(), ...Object.keys(state.files)]),
    ].toSorted();
    const groups = new Map<string | null, Changed[]>();
    const skipped: string[] = [];
    await inOrder(paths, async (path) => {
      if (state.frozen[path] !== undefined) {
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
      groups.set(base, [
        ...(groups.get(base) ?? []),
        { path, size: bytes?.length ?? 0 },
      ]);
    });
    return { groups, skipped };
  };

  /** Pushes every file changed here, one operation per revision and per part one call can carry. */
  const pushAll = async () => {
    const { groups, skipped } = await changedHere();
    const parts = [...groups].flatMap(([base, files]) =>
      chunks(files).map((chunk) => ({ base, chunk }))
    );
    const landings = await inOrder(parts, async ({ base, chunk }) => ({
      count: chunk.length,
      landing: await pushGroup(base, chunk),
    }));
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
    const bytes = new Map<string, Uint8Array | null>();
    const still = await inOrder(
      Object.entries(pending.sent),
      async ([path, blob]) => {
        const now = (await vault.read(path)) ?? null;
        bytes.set(path, now);
        return (now === null ? null : await blobId(now)) === blob;
      }
    );
    await (still.every(Boolean)
      ? send(pending, bytes)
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
    if (head === null) {
      return;
    }
    await inOrder(
      frozen.filter(([, entry]) => !waiting.has(entry.conflict)),
      async ([path, entry]) => {
        const localBlob = await blobOf(await vault.read(path));
        if (localBlob === (entry.blob ?? undefined)) {
          const present = await presentAt(remote, device.id, path, head);
          const bytes = present
            ? await download(remote, path, head)
            : undefined;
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
        await save({
          ...state,
          frozen: withKey(state.frozen, path, undefined),
        });
      }
    );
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
