// What every handler starts from: the settings, the vault folder they name, checked, and its
// repository opened (made on first use, hand changes absorbed). Git failures reach callers as
// FolderUnavailable naming the git verb, never its output.
import { Effect } from "effect";

import { FolderUnavailable } from "./contract/failures.ts";
import { openRepository } from "./folder.ts";
import { GitFailed } from "./git.ts";
import type { Author } from "./repository.ts";
import { settings } from "./settings.ts";
import { openFolder } from "./vault.ts";

/** A Git failure as the caller sees it. */
export const gitUnavailable = (failure: GitFailed) =>
  new FolderUnavailable({ code: `git-${failure.command}-${failure.exit}` });

/** Effects that run git report its failures as FolderUnavailable. */
export const vaultIo = <A, E, R>(
  effect: Effect.Effect<A, E, R>
): Effect.Effect<A, Exclude<E, GitFailed> | FolderUnavailable, R> =>
  Effect.mapError(effect, (failure) => {
    if (failure instanceof GitFailed) {
      return gitUnavailable(failure);
    }
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- what is not a GitFailed is the rest of E.
    return failure as Exclude<E, GitFailed>;
  });

/** The settings, the folder and the repository's head. */
export const current = Effect.gen(function* currentEffect() {
  const values = yield* settings.get;
  const folder = yield* openFolder(values.folder, values.excluded);
  const head = yield* vaultIo(openRepository(folder.root));
  return { dir: folder.root, folder, head, values };
});

/** Who an agent's write is by. */
export const agent = (name: string): Author => ({
  // check-public: allow-next-line a placeholder under .invalid, the domain reserved for exactly that
  email: "agent@obsidian.invalid",
  name,
});

/** Who a device's write is by. */
export const deviceAuthor = (device: string, name: string): Author => ({
  email: `${device}@device.obsidian.invalid`,
  name,
});
