/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What a look keeps between looks, in iii's state worker, and what one look carries while it runs.
// A value is written only when it differs from the one kept.
import { Effect, Option, Schema } from "effect";
import { KeyValueStore } from "effect/persistence";

import { Mark } from "./changes.ts";
import { LookUnavailable, Seen, Watch } from "./contracts.ts";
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

// Earlier lists also held event ids. Discard those without losing the other rows.
const storedWatch = Schema.Union([
  Watch,
  Schema.Struct({ ...Watch.fields, kind: Schema.Literal("event") }),
]);

const unchanged = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

export const stores = KeyValueStore.KeyValueStore.pipe(
  Effect.map((kv) => {
    const watches = KeyValueStore.toSchemaStore(kv, Schema.Array(storedWatch));
    const read = watches.get("watches").pipe(
      Effect.map((stored) => {
        const rows: readonly (typeof storedWatch.Type)[] = Option.getOrElse(
          stored,
          () => []
        );
        const feeds = rows.flatMap((row): Watch[] =>
          row.kind === "calendar" ? [row] : []
        );
        return { feeds, migrated: feeds.length !== rows.length };
      })
    );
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
        read,
        get: read.pipe(Effect.map(({ feeds }) => feeds)),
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
  /** Tries that may have landed before a change is given up (the `eventAttempts` setting). */
  readonly attempts: number;
  /** Each source whose due changes were raised in this look, and each change raised, by `dueName`. */
  readonly tried: Set<string>;
  /** Each failed raise's engine code, and each change given up, for the look's wide event. */
  readonly notRaised: Record<string, string>;
  readonly gaveUp: string[];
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
