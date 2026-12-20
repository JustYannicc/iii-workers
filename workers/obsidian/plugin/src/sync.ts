// One sync of a device with the vault on the engine: settle a push whose answer was lost, take the
// resolutions of conflicts a person resolved, pull, push what changed here, then pull what the push
// merged. The state is saved at every step, so a sync cut short anywhere resumes from where it was.
import { createPull } from "./pull.ts";
import { createPush } from "./push.ts";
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
}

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

  const run = async (): Promise<SyncReport> => {
    state = { ...emptyState, ...(await options.store.load()) };
    await options.remote.hello({
      device: options.device.id,
      name: options.device.name,
    });
    await pull.indexHere();
    await push.recover();
    await pull.thaw();
    const first = await pull.pullAll();
    const { conflicts, pushed, skipped } = await push.pushAll(
      await pull.indexHere()
    );
    const second = pushed > 0 ? await pull.pullAll() : 0;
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
