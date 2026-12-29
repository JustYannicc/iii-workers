// Bringing the vault's changes to the device. A file that still matches its baseline takes the
// vault's version; one changed here is left for the push. Nothing is ever deleted here (a file the
// vault deleted goes to Obsidian's trash, only while it is what the device last saw), and a write
// happens only while the file is still what the device last saw. Writes and trashes are recorded
// before they are made, a batch at a time, and every file a pull touches stays on the recheck list
// until the pull's revision is saved, so a pull cut short anywhere leaves nothing missing and
// nothing mistaken for an edit here. A file the device cannot take (the vault will not hand it
// over, it is larger than the device holds, or Obsidian refuses to write it) is named and passed
// over, and the rest of the sync goes on.
import { blobId } from "./bytes.ts";
import { clashes, localIndex, same, spelledHere } from "./spelling.ts";
import type { LocalIndex } from "./spelling.ts";
import { inOrder, withKey, withKeys } from "./steps.ts";
import {
  allPages,
  decodeRefusal,
  download,
  including,
  refusalTag,
  treeAt,
} from "./transfer.ts";
import type { Change } from "./transfer.ts";
import type { Applying, Baseline, Core } from "./types.ts";

/** Writes and trashes recorded in one save before they are made, and settled in one after. */
const AT_ONCE = 64;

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

const batches = <T>(items: readonly T[]) =>
  Array.from({ length: Math.ceil(items.length / AT_ONCE) }, (_, at) =>
    items.slice(at * AT_ONCE, (at + 1) * AT_ONCE)
  );

const baseline = (blob: string | null, at: string): Baseline | undefined =>
  blob === null ? undefined : { at, blob };

/** The file here as a pull found it: its spelling and blob, both undefined when there is none. */
interface Here {
  readonly path: string | undefined;
  readonly blob: string | undefined;
}

/** The vault's version of a file to make the file here: `blob` (null: none) at `revision`. */
interface Taking {
  readonly identity: string;
  readonly here: Here;
  readonly remotePath: string;
  readonly blob: string | null;
  readonly revision: string;
  /** Taking a resolved conflict's resolution: the conflict stops waiting in the same save. */
  readonly thawed: boolean;
}

/**
 * What became of one: made; passed over because the file moved on meanwhile; not possible here
 * (named, and tried again when the vault's version changes); or Obsidian failed while making it
 * (named, its record kept for the next start to settle, tried again on the next pull).
 */
type Outcome = "made" | "moved" | "cannot" | "failed";

/** Obsidian's write or trash: false when the file moved on, failed when Obsidian threw. */
const locally = async (step: () => Promise<boolean>): Promise<Outcome> => {
  try {
    return (await step()) ? "made" : "moved";
  } catch {
    return "failed";
  }
};

export const createPull = (core: Core) => {
  const { device, remote, vault } = core;

  const fileHere = async (index: LocalIndex, identity: string) => {
    const path = spelledHere(index, identity);
    const bytes = path === undefined ? undefined : await vault.read(path);
    const here: Here = {
      blob: bytes === undefined ? undefined : await blobId(bytes),
      path,
    };
    return here;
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
      files: withKey(state.files, identity, baseline(blob, revision)),
      frozen: thawed
        ? withKey(state.frozen, identity, undefined)
        : state.frozen,
    });
  };

  /** The vault's bytes, or undefined when the vault will not hand them over or they are too large. */
  const fetched = async ({ remotePath, revision }: Taking) => {
    try {
      return await download(remote, remotePath, revision, core.maxFileBytes);
    } catch (error) {
      const refusal = refusalTag(decodeRefusal(error));
      if (refusal === "BadPath" || refusal === "FileTooLarge") {
        return;
      }
      throw error;
    }
  };

  const make = async (taking: Taking): Promise<Outcome> => {
    const { blob, here, remotePath } = taking;
    if (blob === null) {
      const { blob: expected, path } = here;
      if (path === undefined || expected === undefined) {
        return "made";
      }
      return await locally(async () => await vault.trash(path, expected));
    }
    const bytes = await fetched(taking);
    if (bytes === undefined) {
      return "cannot";
    }
    return await locally(
      async () => await vault.write(here.path ?? remotePath, bytes, here.blob)
    );
  };

  /** Makes each, a batch at a time: recorded in one save, made in turn, settled in one save. */
  const takeAll = async (takings: readonly Taking[]) => {
    const made = new Set<string>();
    const passed = new Set<string>();
    const named: string[] = [];
    await inOrder(batches(takings), async (batch) => {
      const before = core.state();
      await core.save({
        ...before,
        applying: withKeys(
          before.applying,
          new Map<string, Applying>(
            batch.map(({ blob, identity, revision }) => [
              identity,
              { at: revision, target: blob },
            ])
          )
        ),
      });
      const outcomes = await inOrder(batch, async (taking) => ({
        outcome: await make(taking),
        taking,
      }));
      const cleared = new Map<string, undefined>();
      const files = new Map<string, Baseline | undefined>();
      const thawed = new Map<string, undefined>();
      for (const { outcome, taking } of outcomes) {
        const { blob, here, identity, remotePath, revision } = taking;
        if (outcome !== "failed") {
          cleared.set(identity, undefined);
        }
        if (outcome === "cannot" || outcome === "failed") {
          named.push(here.path ?? remotePath);
        }
        if (outcome === "cannot" || outcome === "failed") {
          // Not again this run: a failed one comes back at the next start, by its kept record.
          passed.add(identity);
        }
        if (outcome === "made") {
          made.add(identity);
          files.set(identity, baseline(blob, revision));
          if (taking.thawed) {
            thawed.set(identity, undefined);
          }
        }
      }
      const after = core.state();
      await core.save({
        ...after,
        applying: withKeys(after.applying, cleared),
        files: withKeys(after.files, files),
        frozen: withKeys(after.frozen, thawed),
      });
      return batch;
    });
    return { made, named, passed };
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
    const became = found.filter((entry) => entry.became);
    const state = core.state();
    await core.save({
      ...state,
      applying: {},
      files: withKeys(
        state.files,
        new Map(
          became.map(({ at, identity, target }) => [
            identity,
            baseline(target, at),
          ])
        )
      ),
      frozen: withKeys(
        state.frozen,
        new Map(became.map(({ identity }) => [identity, undefined]))
      ),
      recheck: including(
        state.recheck,
        ...found.map(({ identity }) => identity)
      ),
    });
  };

  /**
   * Brings every unchanged file to the vault's current revision: what changed since the last pull,
   * and every file waiting to be checked, compared with the vault's tree at that revision. Files
   * waiting as a conflict, or with two files here, wait on; so does one that moved on meanwhile or
   * that Obsidian failed to write. One the device cannot take is named and left until the vault's
   * version changes. Returns how many it settled, and the names of those it could not take.
   */
  const pullAll = async () => {
    const pages = await allPages(remote, device.id, core.state().head);
    if (pages.head === null) {
      return { named: [], pulled: 0 };
    }
    const { head } = pages;
    const index = localIndex(vault.list());
    const changed = byIdentity(pages.changes);
    await core.save({
      ...core.state(),
      recheck: including(core.state().recheck, ...changed.keys()),
    });
    const { files, frozen, recheck } = core.state();
    const settling = recheck.filter(
      (identity) => frozen[identity] === undefined && !clashes(index, identity)
    );
    const tree = settling.some((identity) => !changed.has(identity))
      ? await treeAt(remote, device.id, head)
      : new Map<string, Change>();
    const agreed = new Map<string, Baseline | undefined>();
    const takings: Taking[] = [];
    await inOrder(settling, async (identity) => {
      const found = changed.get(identity) ?? tree.get(identity);
      const here = await fileHere(index, identity);
      const blob = found?.blob ?? null;
      if (here.blob === (blob ?? undefined)) {
        agreed.set(identity, baseline(blob, head));
      } else if (here.blob === files[identity]?.blob) {
        // Unchanged here since its baseline: it takes the vault's version.
        takings.push({
          blob,
          here,
          identity,
          remotePath: found?.path ?? identity,
          revision: head,
          thawed: false,
        });
      }
      return identity;
    });
    if (agreed.size > 0) {
      const state = core.state();
      await core.save({ ...state, files: withKeys(state.files, agreed) });
    }
    const { made, named, passed } = await takeAll(takings);
    const settled = new Set([...agreed.keys(), ...made, ...passed]);
    await core.save({
      ...core.state(),
      head,
      recheck: core
        .state()
        .recheck.filter((identity) => !settled.has(identity)),
    });
    return { named, pulled: agreed.size + made.size };
  };

  /**
   * Frozen files whose conflict a person resolved. A file still as it was sent takes the
   * resolution (the device's version is in the vault's history, a parent of the resolution); a
   * file edited here since is agreed to be at the sent commit, so the edit is pushed on top of the
   * resolution, never replaced by it. One with two files here waits until one goes. Returns the
   * names of resolutions the device could not take.
   */
  const thaw = async (index: LocalIndex): Promise<readonly string[]> => {
    const frozen = Object.entries(core.state().frozen);
    if (frozen.length === 0) {
      return [];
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
      return [];
    }
    const tree = await treeAt(remote, device.id, head);
    const takings: Taking[] = [];
    await inOrder(resolved, async ([identity, entry]) => {
      const here = await fileHere(index, identity);
      const found = tree.get(identity);
      const blob = found?.blob ?? null;
      if (here.blob !== (entry.blob ?? undefined)) {
        await agree(identity, entry.blob, entry.commit, true);
      } else if (here.blob === (blob ?? undefined)) {
        await agree(identity, blob, head, true);
      } else {
        takings.push({
          blob,
          here,
          identity,
          remotePath: found?.path ?? identity,
          revision: head,
          thawed: true,
        });
      }
      return identity;
    });
    const { named } = await takeAll(takings);
    return named;
  };

  return { pullAll, settleApplying, thaw };
};
