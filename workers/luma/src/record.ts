/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What a look keeps between looks, in iii's state worker, and how one source is compared and its
// changes raised. A source's snapshot is replaced only when every change found in it was raised,
// so a raise the engine refused is found again on the next look: raised at least once, never lost.
// A snapshot is written only when it differs from the one kept.
import { Effect, Option, Schema } from "effect";
import { KeyValueStore } from "effect/persistence";
import { raise } from "iii-effect";

import { Mark, sourceChanges } from "./changes.ts";
import type { Found, Seens, SourceOptions } from "./changes.ts";
import { LookUnavailable, onChange, Seen, Watch } from "./contracts.ts";
import type { CheckReport, SourceKind } from "./contracts.ts";

/** The state scope everything this worker keeps lives in. */
export const SCOPE = "luma-watch";

/** Per hosted calendar: each event in the guest window, and each guest's mark. */
const Marks = Schema.Record(Schema.String, Schema.Record(Schema.String, Mark));
export type Marks = typeof Marks.Type;

/** Where changes come from: its kind, its id, and the connect account it is read through. */
export interface Source {
  readonly kind: SourceKind;
  readonly id: string;
  readonly account: string | null;
}

/** How a source is named in reports and in the state it keeps. */
export const sourceKey = (source: {
  readonly kind: SourceKind;
  readonly id: string;
}) => `${source.kind}:${source.id}`;

export const watchKindOf = (id: string) =>
  id.startsWith("cal-") ? "calendar" : "event";

const unchanged = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

export const stores = KeyValueStore.KeyValueStore.pipe(
  Effect.map((kv) => {
    const watches = KeyValueStore.toSchemaStore(kv, Schema.Array(Watch));
    const strings = KeyValueStore.toSchemaStore(
      kv,
      Schema.Array(Schema.String)
    );
    const last = KeyValueStore.toSchemaStore(kv, Schema.String);
    return {
      lastCheck: {
        get: last.get("last-check").pipe(Effect.map(Option.getOrNull)),
        set: (at: string) => last.set("last-check", at),
      },
      /** The sources the last look read, so those it no longer reads can be forgotten. */
      looked: {
        get: strings
          .get("looked")
          .pipe(Effect.map(Option.getOrElse((): readonly string[] => []))),
        set: (keys: readonly string[]) => strings.set("looked", keys),
      },
      marks: KeyValueStore.toSchemaStore(
        KeyValueStore.prefix(kv, "guests/"),
        Marks
      ),
      seen: KeyValueStore.toSchemaStore(
        KeyValueStore.prefix(kv, "seen/"),
        Schema.Record(Schema.String, Seen)
      ),
      watchList: {
        get: watches
          .get("watches")
          .pipe(Effect.map(Option.getOrElse((): readonly Watch[] => []))),
        set: (list: readonly Watch[]) => watches.set("watches", list),
      },
    };
  })
);

/** Write a value only when it differs from the one kept. */
export const keep = <A, E>(
  store: { readonly set: (key: string, value: A) => Effect.Effect<void, E> },
  key: string,
  before: Option.Option<A>,
  value: A
) =>
  Option.isSome(before) && unchanged(before.value, value)
    ? Effect.void
    : store.set(key, value);

export interface Look {
  readonly now: Date;
  /** Every source read in this look, by key. */
  readonly looked: Set<string>;
  readonly report: {
    changes: CheckReport["changes"][number][];
    checked: string[];
    first_look: string[];
    skipped: { reason: string; source: string }[];
  };
}

/** Why a source could not be read, in words for the report. */
const why = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure);

export const skip = (look: Look, source: string) => (failure: unknown) =>
  Effect.sync(() => look.report.skipped.push({ reason: why(failure), source }));

/** As `skip`, but an account that is not connected is nothing to report when `quiet`. */
export const skipUnless =
  (look: Look, source: string, quiet: boolean) =>
  (failure: { readonly _tag: string }) =>
    quiet && failure._tag === "AccountNotFound"
      ? Effect.void
      : skip(look, source)(failure);

export const unavailable = (problem: { readonly message: string }) =>
  new LookUnavailable({ reason: problem.message });

/** Raise each change; true when every one was raised. A refusal is reported, not hidden. */
export const raiseAll = (
  look: Look,
  source: Source,
  changes: readonly Found[]
) =>
  Effect.all(
    changes.map((change) =>
      raise(onChange, {
        ...change,
        account: source.account,
        fields: [...change.fields],
        seen_at: look.now.toISOString(),
        source: { id: source.id, kind: source.kind },
      }).pipe(
        Effect.as(true),
        Effect.tap(() =>
          Effect.sync(() =>
            look.report.changes.push({
              event_id: change.event.id,
              kind: change.kind,
              source: sourceKey(source),
            })
          )
        ),
        Effect.catchTag("CallFailed", ({ message }) =>
          skip(
            look,
            sourceKey(source)
          )(
            `luma::on-change was not raised, so this will be looked at again: ${message}`
          ).pipe(Effect.as(false))
        )
      )
    )
  ).pipe(Effect.map((raised) => raised.every(Boolean)));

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
    if (yield* raiseAll(look, source, found)) {
      yield* keep(seen, key, before, next);
    }
    return new Set(
      found.filter((f) => f.kind === "event.added").map((f) => f.event.id)
    );
  });
