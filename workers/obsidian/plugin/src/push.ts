// Sending what changed here. The files on the device are the queue: a file whose blob differs from
// its baseline was edited here and is pushed on the revision it was edited on. A push is recorded
// as pending before it leaves, so a lost answer is settled from the vault's record. A push the vault
// refuses for good is tried again file by file; a file refused alone waits here, named in the
// report, until it changes, and the rest keep syncing.
import { blobId } from "./bytes.ts";
import { clashes } from "./spelling.ts";
import type { LocalIndex } from "./spelling.ts";
import { inOrder, withKey } from "./steps.ts";
import {
  chunks,
  decodeRefusal,
  refusalTag,
  settle,
  toWire,
  worstWire,
} from "./transfer.ts";
import type { WireEdit } from "./transfer.ts";
import type { Core, Landing, Pending } from "./types.ts";

interface Ready {
  readonly blob: string | null;
  readonly wire: WireEdit;
  readonly size: number;
}

type Outcome =
  | { readonly count: number; readonly landing: Landing }
  | { readonly refused: string };

export const createPush = (core: Core) => {
  const { device, remote, vault } = core;

  /** Sends one push and settles its answer. Recorded as pending before it is sent. */
  const send = async (pending: Pending, edits: readonly WireEdit[]) => {
    await core.save({ ...core.state(), pending });
    const landing = await remote.push({
      base: pending.base,
      device: device.id,
      edits: edits.map(({ content, encoding, path }) =>
        encoding === undefined ? { content, path } : { content, encoding, path }
      ),
      operation: pending.operation,
    });
    await core.save(settle(core.state(), pending, landing));
    return landing;
  };

  const forget = async () => {
    await core.save({ ...core.state(), pending: null });
  };

  /**
   * Sends one part. One the vault refuses for good goes again file by file (a revision the vault
   * does not have goes again as new files, which meet whatever the vault holds as a conflict); a
   * file refused alone is kept here with the blob that was refused.
   */
  const deliver = async (
    base: string | null,
    part: readonly Ready[]
  ): Promise<readonly Outcome[]> => {
    const pending = {
      base,
      operation: core.operation(),
      sent: Object.fromEntries(part.map(({ blob, wire }) => [wire.path, blob])),
    };
    try {
      const landing = await send(
        pending,
        part.map(({ wire }) => wire)
      );
      return [{ count: part.length, landing }];
    } catch (error) {
      const refusal = refusalTag(decodeRefusal(error));
      if (refusal === null) {
        // Offline, or the vault's folder away: pending stays, and is settled or sent again.
        throw error;
      }
      await forget();
      if (refusal === "RevisionNotFound" && base !== null) {
        return await deliver(null, part);
      }
      const [only] = part;
      if (part.length > 1 || only === undefined) {
        const each = await inOrder(
          part,
          async (one) => await deliver(base, [one])
        );
        return each.flat();
      }
      const state = core.state();
      await core.save({
        ...state,
        refused: withKey(state.refused, only.wire.path, only.blob),
      });
      return [{ refused: only.wire.path }];
    }
  };

  /**
   * Files changed here on one revision, cut into pushes by the most each can take, and read a part
   * at a time (so what is sent and recorded is what is on disk, and a phone holds one part). A file
   * grown past the limit since the scan stays here, named.
   */
  const pushGroup = async (
    base: string | null,
    items: readonly { readonly path: string; readonly size: number }[]
  ) => {
    const perPart = await inOrder(chunks(items), async (part) => {
      const read = await inOrder(part, async ({ path }) => {
        const bytes = (await vault.read(path)) ?? null;
        return {
          blob: bytes === null ? null : await blobId(bytes),
          bytes,
          path,
        };
      });
      const grown = read.filter(
        ({ bytes }) => bytes !== null && bytes.length > core.maxFileBytes
      );
      const ready = read
        .filter((item) => !grown.includes(item))
        .map(({ blob, bytes, path }) => {
          const wire = toWire(path, bytes);
          return { blob, size: wire.size, wire };
        });
      // A file grown since the scan can make the part more than one push carries: cut it again.
      const sent = await inOrder(
        chunks(ready),
        async (exact) => await deliver(base, exact)
      );
      return { grown: grown.map(({ path }) => path), outcomes: sent.flat() };
    });
    return {
      grown: perPart.flatMap(({ grown }) => grown),
      outcomes: perPart.flatMap(({ outcomes }) => outcomes),
    };
  };

  /**
   * What changed here, grouped by the revision each change was made on, each with the most it
   * takes in a push; and what stays here: files too large, named like another file but for case,
   * or refused for good and unchanged since.
   */
  const changedHere = async (index: LocalIndex) => {
    const { files, frozen } = core.state();
    const paths = [
      ...new Set([...index.listed, ...Object.keys(files)]),
    ].toSorted();
    const groups = new Map<string | null, { path: string; size: number }[]>();
    const skipped: string[] = [];
    const cleared: string[] = [];
    await inOrder(paths, async (path) => {
      if (frozen[path] !== undefined) {
        return;
      }
      // Two files here that differ only in case are one file to the vault: neither goes.
      if (clashes(index, path)) {
        skipped.push(path);
        return;
      }
      const bytes = await vault.read(path);
      if (bytes !== undefined && bytes.length > core.maxFileBytes) {
        skipped.push(path);
        return;
      }
      const blob = bytes === undefined ? null : await blobId(bytes);
      const refused = core.state().refused[path];
      if (refused !== undefined) {
        if (refused === blob) {
          skipped.push(path);
          return;
        }
        cleared.push(path);
      }
      const baseline = files[path];
      if ((blob ?? undefined) === baseline?.blob) {
        return;
      }
      // A file new here is a change to an empty start (null), so a note the vault also has meets
      // it as a conflict, never an overwrite.
      const base = baseline?.at ?? null;
      const size = worstWire(bytes === undefined ? null : bytes.length);
      groups.set(base, [...(groups.get(base) ?? []), { path, size }]);
    });
    if (cleared.length > 0) {
      const state = core.state();
      await core.save({
        ...state,
        refused: Object.fromEntries(
          Object.entries(state.refused).filter(
            ([path]) => !cleared.includes(path)
          )
        ),
      });
    }
    return { groups, skipped };
  };

  /** Pushes every file changed here, one operation per revision and per part one call can carry. */
  const pushAll = async (index: LocalIndex) => {
    const { groups, skipped } = await changedHere(index);
    const perGroup = await inOrder(
      [...groups],
      async ([base, items]) => await pushGroup(base, items)
    );
    const outcomes = perGroup.flatMap((group) => group.outcomes);
    const conflicts: string[] = [];
    const refused: string[] = [];
    let pushed = 0;
    for (const outcome of outcomes) {
      if ("refused" in outcome) {
        refused.push(outcome.refused);
      } else if (outcome.landing.conflict === null) {
        pushed += outcome.count;
      } else {
        conflicts.push(outcome.landing.conflict.conflict);
      }
    }
    return {
      conflicts,
      pushed,
      skipped: [
        ...skipped,
        ...perGroup.flatMap(({ grown }) => grown),
        ...refused,
      ],
    };
  };

  /**
   * A push whose answer was lost. Settled from the vault's record; when the vault does not know it
   * as landed or conflicted, sent again under the same id if the files are still what was sent,
   * so a push recorded but never landed lands once. Otherwise, or when the vault refuses it for
   * good, the files are simply changed here and go with the next push.
   */
  const recover = async () => {
    const { pending } = core.state();
    if (pending === null) {
      return;
    }
    const { landing } = await remote.status({ operation: pending.operation });
    if (landing !== null) {
      await core.save(settle(core.state(), pending, landing));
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
    if (!read.every((item) => item.same)) {
      await forget();
      return;
    }
    try {
      await send(
        pending,
        read.map(({ wire }) => wire)
      );
    } catch (error) {
      if (refusalTag(decodeRefusal(error)) === null) {
        throw error;
      }
      await forget();
    }
  };

  return { pushAll, recover };
};
