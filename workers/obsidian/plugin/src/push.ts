// Sending what changed here. The files on the device are the queue: a file whose blob differs from
// its baseline was edited here and is pushed on the revision it was edited on. A push is recorded
// as pending before it leaves, so a lost answer is settled from the vault's record. A push the vault
// refuses for good is tried again file by file; a file refused alone waits here, named in the
// report, until it changes, and the rest keep syncing.
import { blobId } from "./bytes.ts";
import { clashes, localIndex, same, spelledHere } from "./spelling.ts";
import type { LocalIndex } from "./spelling.ts";
import { inOrder, withKey } from "./steps.ts";
import {
  allPages,
  PUSH_FILES,
  PUSH_WIRE_BYTES,
  decodeRefusal,
  refusalTag,
  settle,
  toWire,
} from "./transfer.ts";
import type { WireEdit } from "./transfer.ts";
import type { Core, Landing, Pending } from "./types.ts";

/** A file changed here: its identity, its spelling here (none for a delete), as which path it goes. */
interface Changed {
  readonly identity: string;
  readonly here: string | undefined;
  readonly path: string;
}

/** A file read and ready to send. */
interface Ready {
  readonly identity: string;
  readonly blob: string | null;
  readonly wire: WireEdit;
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
   * Sends one part. One the vault refuses for good goes again file by file (on a revision the
   * vault does not have, as new files, which meet whatever the vault holds as a conflict); a file
   * refused alone is kept here with the blob that was refused. An id the vault knows with other
   * edits is dropped: its files stay changed here and go under a fresh id on the next run.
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
      if (refusal === "OperationReused") {
        return [];
      }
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
        refused: withKey(state.refused, only.identity, only.blob),
      });
      return [{ refused: only.wire.path }];
    }
  };

  /**
   * Files changed here on one revision, each read as it is added to a push and the push sent as
   * soon as the next file would not fit, so what is sent and recorded is what is on disk and a
   * device holds one push at a time. A file grown past the limit since the scan stays here, named.
   */
  const pushGroup = async (base: string | null, items: readonly Changed[]) => {
    const grown: string[] = [];
    const outcomes: Outcome[] = [];
    let part: Ready[] = [];
    let size = 0;
    // The files here, listed again for each push: a delete goes only while no file has its name.
    let listed: LocalIndex | undefined;
    const stillGone = (identity: string) => {
      listed ??= localIndex(vault.list());
      return listed.here.has(identity) || clashes(listed, identity)
        ? undefined
        : null;
    };
    const flush = async () => {
      const sending = part;
      part = [];
      size = 0;
      listed = undefined;
      if (sending.length > 0) {
        outcomes.push(...(await deliver(base, sending)));
      }
    };
    await inOrder(items, async ({ here, identity, path }) => {
      const bytes =
        here === undefined ? stillGone(identity) : await vault.read(here);
      if (bytes === undefined) {
        // Renamed, gone or made since the scan: sent as nothing, it is looked at again next run.
        return;
      }
      if (bytes !== null && bytes.length > core.maxFileBytes) {
        grown.push(path);
        return;
      }
      const wire = toWire(path, bytes);
      if (part.length >= PUSH_FILES || size + wire.size > PUSH_WIRE_BYTES) {
        await flush();
      }
      part.push({
        blob: bytes === null ? null : await blobId(bytes),
        identity,
        wire,
      });
      size += wire.size;
    });
    await flush();
    return { grown, outcomes };
  };

  /**
   * What changed here, grouped by the revision each change was made on; and what stays here:
   * files too large, named like another file but for case, or refused for good and unchanged since.
   */
  const changedHere = async (index: LocalIndex) => {
    const { applying, files, frozen, refused } = core.state();
    const identities = [
      ...new Set([
        ...index.here.keys(),
        ...Object.keys(files),
        ...Object.keys(refused),
      ]),
    ].toSorted();
    const groups = new Map<string | null, Changed[]>();
    // Two files here that differ only in case are one file to the vault: neither goes.
    const skipped = [...index.clashing.values()].flat();
    const cleared: string[] = [];
    await inOrder(identities, async (identity) => {
      // A write or trash Obsidian failed on may have happened: it waits until the next start
      // settles it by what the file became, never pushed as an edit or delete meanwhile.
      if (
        frozen[identity] !== undefined ||
        applying[identity] !== undefined ||
        clashes(index, identity)
      ) {
        return;
      }
      const here = spelledHere(index, identity);
      const bytes = here === undefined ? undefined : await vault.read(here);
      if (bytes !== undefined && bytes.length > core.maxFileBytes) {
        skipped.push(here ?? identity);
        return;
      }
      const blob = bytes === undefined ? null : await blobId(bytes);
      const refusedBlob = refused[identity];
      const baseline = files[identity];
      const agreed = (blob ?? undefined) === baseline?.blob;
      if (refusedBlob !== undefined) {
        // Kept while it is what the vault refused; cleared once it changed or the vault agrees.
        if (refusedBlob === blob && !agreed) {
          skipped.push(here ?? identity);
          return;
        }
        cleared.push(identity);
      }
      if (agreed) {
        return;
      }
      // A file new here is a change to an empty start (null), so a note the vault also has meets
      // it as a conflict, never an overwrite. A delete goes by identity: the vault spells it.
      const base = baseline?.at ?? null;
      groups.set(base, [
        ...(groups.get(base) ?? []),
        { here, identity, path: here ?? identity },
      ]);
    });
    if (cleared.length > 0) {
      const state = core.state();
      await core.save({
        ...state,
        refused: Object.fromEntries(
          Object.entries(state.refused).filter(
            ([identity]) => !cleared.includes(identity)
          )
        ),
      });
    }
    return { groups, skipped };
  };

  /** Pushes every file changed here, one operation per revision and per push one call can carry. */
  const pushAll = async (index: LocalIndex) => {
    const { groups, skipped } = await changedHere(index);
    const perGroup = await inOrder(
      [...groups],
      async ([base, items]) => await pushGroup(base, items)
    );
    const conflicts: string[] = [];
    const refused: string[] = [];
    let pushed = 0;
    for (const outcome of perGroup.flatMap((group) => group.outcomes)) {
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
   * as landed or conflicted, sent again exactly as it was (same id, same paths) if the files are
   * still what was sent, so a push recorded but never landed lands once. Otherwise (a file changed,
   * one with two files here now, or the vault refusing it) the files are simply changed here and go
   * with the next push.
   */
  const recover = async (index: LocalIndex) => {
    const { pending } = core.state();
    if (pending === null) {
      return;
    }
    const { landing } = await remote.status({ operation: pending.operation });
    if (landing !== null) {
      // The record is taken only when its commit holds what was sent: an id the vault knows with
      // other edits would otherwise make an edit never sent look agreed, and a pull replace it.
      const { changes } = await allPages(
        remote,
        device.id,
        pending.base,
        0,
        landing.commit
      );
      const made = new Map<string, string | null>();
      for (const { blob, path } of changes) {
        // Spelled twice (deleted under one spelling, made under another): the file there wins.
        if ((made.get(same(path)) ?? null) === null) {
          made.set(same(path), blob);
        }
      }
      const sent = new Map(
        Object.entries(pending.sent).map(([path, blob]) => [same(path), blob])
      );
      // Of a push that conflicted the vault keeps only the files that clash: all it has must have
      // been sent, not the other way round. The others are in no record and go again.
      const ours =
        landing.conflict === null
          ? [...sent].every(([path, blob]) =>
              made.has(path)
                ? made.get(path) === blob
                : blob === null && pending.base === null
            )
          : [...made].every(
              ([path, blob]) => sent.has(path) && sent.get(path) === blob
            );
      await (ours
        ? core.save(settle(core.state(), pending, landing))
        : forget());
      return;
    }
    const sent = Object.entries(pending.sent);
    if (sent.some(([path]) => clashes(index, same(path)))) {
      await forget();
      return;
    }
    const read = await inOrder(sent, async ([path, blob]) => {
      const here = spelledHere(index, same(path));
      const bytes =
        here === undefined ? null : ((await vault.read(here)) ?? null);
      return {
        same: (bytes === null ? null : await blobId(bytes)) === blob,
        wire: toWire(path, bytes),
      };
    });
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
