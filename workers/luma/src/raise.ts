/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// How one source is compared with the last look and its changes raised. A look always keeps what it
// read. Each change is raised on its own: one whose raise fails stays due under its source, in iii's
// state worker, and is raised again at the next look. A failure that may have landed (`TIMEOUT`, a
// lost answer) counts a try, and after `eventAttempts` tries the change is given up once, said as
// `gave_up` on the look's wide event; a refusal (`FORBIDDEN`, `function_not_found`) never landed,
// counts none and stays due. Every failed raise is said as `not_raised` with its code.
import { Effect, Option, Schema } from "effect";
import { KeyValueStore } from "effect/persistence";
import { neverLanded, raise } from "iii-effect";

import { eventChanges, sourceChanges } from "./changes.ts";
import type { Found, Seens, SourceOptions } from "./changes.ts";
import { Change, onChange } from "./contracts.ts";
import { keep, skip, sourceKey, stores } from "./record.ts";
import type { Look, Source } from "./record.ts";

/** A change still to be raised, and how many tries that may have landed it has had. */
const DueChange = Schema.Struct({ change: Change, tries: Schema.Int });
type DueChange = typeof DueChange.Type;

/** Per source: its changes still due, by `changeKey`. */
const Due = Schema.Record(Schema.String, DueChange);
type Due = typeof Due.Type;

const dueStore = KeyValueStore.KeyValueStore.pipe(
  Effect.map((kv) =>
    KeyValueStore.toSchemaStore(KeyValueStore.prefix(kv, "due/"), Due)
  )
);

/** What a change is due as: one per kind, event and guest. */
const changeKey = (change: Found) =>
  [change.kind, change.event.id, change.guest?.id]
    .filter((part) => part !== undefined)
    .join("/");

/** How a due change is named on the look's wide event and in its `tried`: `<source>/<change>`. */
const dueName = (key: string, id: string) => `${key}/${id}`;

/** Whether a guest change found again while due puts the guest back as they were. */
const guestUndone = (change: Change) =>
  change.kind === "guest.updated" &&
  change.guest !== null &&
  change.guest_before !== null &&
  change.guest.status === change.guest_before.status &&
  change.guest.checked_in === change.guest_before.checked_in;

/**
 * A change found again while due: the newer, shown from what it was before the first of them;
 * none when the second undid the first.
 */
const merged = (older: Change, newer: Change): Change | undefined => {
  const both: Change = {
    ...newer,
    before: older.before,
    guest_before: older.guest_before,
  };
  if (newer.kind === "event.changed" && older.before !== null) {
    const again = eventChanges(older.before, newer.event).find(
      (f) => f.kind === "event.changed"
    );
    return again === undefined ? undefined : { ...both, fields: again.fields };
  }
  return guestUndone(both) ? undefined : both;
};

/** Raise one change; its failure, if it failed. */
const raiseOne = (change: Change) =>
  raise(onChange, change).pipe(
    Effect.as(undefined),
    Effect.catchTag("CallFailed", (failure) => Effect.succeed(failure))
  );

/**
 * Raise what a source has still due and what was found in it now, each on its own, and keep what
 * stays due. What is due is raised once a look, at the source's first call; a change found again
 * after its raise failed in this look waits for the next.
 */
export const raiseChanges = (
  look: Look,
  source: Source,
  found: readonly Found[],
  publicEvents?: Seens
) =>
  Effect.gen(function* raising() {
    const key = sourceKey(source);
    if (found.length === 0 && look.tried.has(key)) {
      return;
    }
    look.tried.add(key);
    const due = yield* dueStore;
    const kept = yield* due.get(key);
    const before = Option.getOrElse(kept, (): Due => ({}));
    // After the start there is no departure event. Check the feed itself before retrying.
    const pending = Object.entries(before).filter(
      ([, { change }]) =>
        publicEvents === undefined ||
        (change.kind !== "event.added" && change.kind !== "event.changed") ||
        Object.hasOwn(publicEvents, change.event.id)
    );
    const next = new Map(pending);
    const raisings = new Map(
      pending.filter(([id]) => !look.tried.has(dueName(key, id)))
    );
    for (const change of found) {
      const id = changeKey(change);
      const older = before[id];
      const now: Change = {
        ...change,
        account: source.account,
        fields: [...change.fields],
        seen_at: look.now.toISOString(),
        source: { id: source.id, kind: source.kind },
      };
      const latest = older === undefined ? now : merged(older.change, now);
      raisings.delete(id);
      next.delete(id);
      if (latest !== undefined) {
        const entry = { change: latest, tries: older?.tries ?? 0 };
        (look.tried.has(dueName(key, id)) ? next : raisings).set(id, entry);
      }
    }
    const giveUp = (id: string) => {
      look.gaveUp.push(dueName(key, id));
      return skip(
        look,
        key
      )(
        `luma::on-change was not raised for ${id} after ${look.attempts} tries that may have landed; given up`
      );
    };
    for (const [id, { change, tries }] of raisings) {
      look.tried.add(dueName(key, id));
      next.delete(id);
      if (tries >= look.attempts) {
        // The bound was lowered below what it already had: given up without another try.
        yield* giveUp(id);
        continue;
      }
      const failed = yield* raiseOne(change);
      if (failed === undefined) {
        look.report.changes.push({
          event_id: change.event.id,
          kind: change.kind,
          source: key,
        });
        continue;
      }
      look.notRaised[dueName(key, id)] = failed.code;
      const counted = neverLanded(failed, onChange) ? tries : tries + 1;
      if (counted >= look.attempts) {
        yield* giveUp(id);
        continue;
      }
      next.set(id, { change, tries: counted });
      yield* skip(
        look,
        key
      )(
        `luma::on-change was not raised for ${id}, so it is raised again at the next look: ${failed.message}`
      );
    }
    if (next.size === 0 && Option.isNone(kept)) {
      return;
    }
    yield* next.size === 0
      ? due.remove(key)
      : keep(due, key, kept, Object.fromEntries(next));
  });

/** Forget what a source no longer looked at still had due: given up, and said so. */
export const forgetDue = (look: Look, key: string) =>
  Effect.gen(function* forgetting() {
    const due = yield* dueStore;
    const left = yield* due.get(key);
    if (Option.isSome(left)) {
      look.gaveUp.push(
        ...Object.keys(left.value).map((id) => dueName(key, id))
      );
      yield* due.remove(key);
    }
  });

/**
 * Compare a source's events with the last look's, raise what changed, keep what was read. Says
 * which events were added (none on a first look). `compare` replaces sourceChanges for a source
 * that is one event.
 */
export const compareSource = (
  look: Look,
  source: Source,
  read: Seens,
  options: SourceOptions & {
    readonly compare?: (before: Seens) => {
      readonly found: Found[];
      readonly next: Seens;
    };
  } = {}
) =>
  Effect.gen(function* comparing() {
    const { seen } = yield* stores;
    const key = sourceKey(source);
    const before = yield* seen.get(key);
    look.report.checked.push(key);
    look.looked.add(key);
    if (Option.isNone(before)) {
      look.report.first_look.push(key);
      yield* seen.set(key, read);
      return new Set<string>();
    }
    const { found, next } =
      options.compare?.(before.value) ??
      sourceChanges(before.value, read, look.now, options);
    yield* raiseChanges(
      look,
      source,
      found,
      source.kind === "calendar" ? next : undefined
    );
    yield* keep(seen, key, before, next);
    return new Set(
      found.filter((f) => f.kind === "event.added").map((f) => f.event.id)
    );
  });
