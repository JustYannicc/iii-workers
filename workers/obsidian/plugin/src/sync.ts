// One sync of a device with the vault on the engine: settle what a run cut short was writing and a
// push whose answer was lost, take the resolutions of conflicts a person resolved, pull, push what
// changed here, then pull what the push merged. The state is saved at every step, so a sync cut
// short anywhere resumes from where it was.
import { createPull } from "./pull.ts";
import { createPush } from "./push.ts";
import { byIdentity, localIndex } from "./spelling.ts";
import type { LocalIndex } from "./spelling.ts";
import { MAX_PUSH_FILE } from "./transfer.ts";
import { emptyState } from "./types.ts";
import type { Core, SyncOptions, SyncState } from "./types.ts";

export type { Device, SyncOptions } from "./types.ts";

export interface SyncReport {
  readonly head: string | null;
  readonly pulled: number;
  readonly pushed: number;
  readonly conflicts: readonly string[];
  /**
   * Files that stay on the device: too large, named like another file but for case, or refused by
   * the vault (until they change).
   */
  readonly skipped: readonly string[];
  /**
   * Files of the vault the device could not take: the vault would not hand them over, they are
   * larger than the device holds, or Obsidian failed to write them. Tried again when they change
   * (a failed write, on every sync).
   */
  readonly notTaken: readonly string[];
  /** How many files here wait for a person to choose, from this sync or an earlier one. */
  readonly waiting: number;
}

type Pushed = Pick<SyncReport, "conflicts" | "pushed" | "skipped">;

export const createSync = (options: SyncOptions) => {
  let state: SyncState = emptyState;
  const core: Core = {
    ...options,
    maxFileBytes: Math.min(options.maxFileBytes, MAX_PUSH_FILE),
    save: async (next) => {
      state = next;
      await options.store.save(next);
    },
    state: () => state,
  };
  const pull = createPull(core);
  const push = createPush(core);

  /**
   * Pushes, and pushes again after a conflict: a push that conflicts lands nothing, so the files
   * that were only in it with the ones that clash go again without them. Every conflict holds at
   * least one of the files pushed (`settle`), and a held file is in no later push, so it ends.
   */
  const pushUntilClear = async (
    here: () => LocalIndex,
    earlier: readonly string[] = [],
    already = 0
  ): Promise<Pushed> => {
    const { conflicts, pushed, skipped } = await push.pushAll(here());
    const all = [...earlier, ...conflicts];
    return conflicts.length === 0
      ? { conflicts: all, pushed: already + pushed, skipped }
      : await pushUntilClear(here, all, already + pushed);
  };

  /** What the vault refused before, once more (`again`), after everything else has gone. */
  const pushAgain = async (
    here: () => LocalIndex,
    first: Pushed
  ): Promise<Pushed> => {
    if (options.again !== true || Object.keys(state.refused).length === 0) {
      return first;
    }
    await core.save({ ...state, refused: {} });
    return await pushUntilClear(here, first.conflicts, first.pushed);
  };

  const run = async (): Promise<SyncReport> => {
    state = byIdentity({ ...emptyState, ...(await options.store.load()) });
    await options.remote.hello({
      device: options.device.id,
      name: options.device.name,
    });
    // The files here are listed again before each step that reads them: the one before may have
    // written some.
    const here = () => localIndex(options.vault.list());
    await pull.settleApplying(here());
    await push.recover(here());
    const thawing = await pull.thaw(here());
    const first = await pull.pullAll();
    const { conflicts, pushed, skipped } = await pushAgain(
      here,
      await pushUntilClear(here)
    );
    const second = pushed > 0 ? await pull.pullAll() : { named: [], pulled: 0 };
    return {
      conflicts,
      head: state.head,
      notTaken: [...new Set([...thawing, ...first.named, ...second.named])],
      pulled: first.pulled + second.pulled,
      pushed,
      skipped,
      waiting: Object.keys(state.frozen).length,
    };
  };

  return { run, state: () => state };
};
