// One sync of a device with the vault on the engine. The files on the device are the queue: a file
// whose blob differs from its baseline was edited here and is pushed on the revision it was edited
// on; a file that still matches its baseline takes whatever the vault has. Nothing is ever deleted
// here (a file the vault deleted goes to Obsidian's trash), and a write only happens while the file
// is still what the device last saw, so an edit made during a sync survives it.
import { asText, blobId, toBase64 } from "./bytes.ts";
import { inOrder, withKey } from "./steps.ts";
import { allPages, chunks, download, presentAt, settle } from "./transfer.ts";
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
  /** Files above this many bytes stay on the device. */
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

interface Edit {
  readonly path: string;
  readonly bytes: Uint8Array | null;
}

const blobOf = async (bytes: Uint8Array | undefined) =>
  bytes === undefined ? undefined : await blobId(bytes);

const toWire = (edit: Edit) => {
  if (edit.bytes === null) {
    return { content: null, path: edit.path };
  }
  const text = asText(edit.bytes);
  return text === null
    ? {
        content: toBase64(edit.bytes),
        encoding: "base64" as const,
        path: edit.path,
      }
    : { content: text, path: edit.path };
};

export const createSync = (options: SyncOptions) => {
  const { device, maxFileBytes, remote, store, vault } = options;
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
    });
  };

  /** Takes the vault's version of a path the device has not changed. False when the device has. */
  const take = async (path: string, blob: string | null, revision: string) => {
    const localBlob = await blobOf(await vault.read(path));
    if (localBlob === (blob ?? undefined)) {
      await agree(path, blob, revision);
      return true;
    }
    if (localBlob !== state.files[path]?.blob) {
      return false;
    }
    if (blob === null) {
      await vault.trash(path);
    } else if (
      !(await vault.write(
        path,
        await download(remote, path, revision),
        localBlob
      ))
    ) {
      return false;
    }
    await agree(path, blob, revision);
    return true;
  };

  /** Brings every unchanged file to the vault's current revision; how many it took. */
  const pullAll = async () => {
    const pages = await allPages(remote, device.id, state.head);
    if (pages.head === null) {
      return 0;
    }
    const { head } = pages;
    const taken = await inOrder(
      pages.changes,
      async (change) =>
        state.frozen[change.path] === undefined &&
        (await take(change.path, change.blob, head))
    );
    await save({ ...state, head });
    return taken.filter(Boolean).length;
  };

  /** One push, recorded as pending before it is sent and settled as soon as it answers. */
  const pushGroup = async (base: string | null, edits: readonly Edit[]) => {
    const sent = Object.fromEntries(
      await inOrder(
        edits,
        async (edit) =>
          [edit.path, (await blobOf(edit.bytes ?? undefined)) ?? null] as const
      )
    );
    const pending: Pending = { base, operation: options.operation(), sent };
    await save({ ...state, pending });
    const landing = await remote.push({
      base,
      device: device.id,
      edits: edits.map(toWire),
      operation: pending.operation,
    });
    await save(settle(state, pending, landing));
    return landing;
  };

  /** What changed here, grouped by the revision each change was made on, and what is too large. */
  const changedHere = async () => {
    const paths = [
      ...new Set([...vault.list(), ...Object.keys(state.files)]),
    ].toSorted();
    const groups = new Map<string | null, Edit[]>();
    const skipped: string[] = [];
    await inOrder(paths, async (path) => {
      if (state.frozen[path] !== undefined) {
        return;
      }
      const bytes = (await vault.read(path)) ?? null;
      if (bytes !== null && bytes.length > maxFileBytes) {
        skipped.push(path);
        return;
      }
      const baseline = state.files[path];
      if ((await blobOf(bytes ?? undefined)) === baseline?.blob) {
        return;
      }
      // A file new here is a change to the vault's first revision (null), so a note the vault also
      // has meets it as a conflict, never an overwrite.
      const base = baseline?.at ?? null;
      groups.set(base, [...(groups.get(base) ?? []), { bytes, path }]);
    });
    return { groups, skipped };
  };

  /** Pushes every file changed here, one operation per revision and size-bounded part. */
  const pushAll = async () => {
    const { groups, skipped } = await changedHere();
    const parts = [...groups].flatMap(([base, edits]) =>
      chunks(edits).map((chunk) => ({ base, chunk }))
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

  /** An answer lost on a past run: settled from the vault's record, or dropped if it never arrived. */
  const recover = async () => {
    const { pending } = state;
    if (pending === null) {
      return;
    }
    const { landing } = await remote.status({ operation: pending.operation });
    await save(
      landing === null
        ? { ...state, pending: null }
        : settle(state, pending, landing)
    );
  };

  /** Frozen paths whose conflict a person resolved: the vault's resolution replaces the device's. */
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
      frozen.filter(([, conflict]) => !waiting.has(conflict)),
      async ([path]) => {
        // The device's version is kept in the vault's history with the conflict; take the vault's.
        const localBlob = await blobOf(await vault.read(path));
        if (await presentAt(remote, device.id, path, head)) {
          const bytes = await download(remote, path, head);
          if (!(await vault.write(path, bytes, localBlob))) {
            return;
          }
          await agree(path, await blobId(bytes), head);
        } else {
          await vault.trash(path);
          await agree(path, null, head);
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
    state = await store.load();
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
