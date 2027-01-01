// Whether the looks behind the events work. An event that never comes reads as "nothing happened", so
// whoever observes `on-check-state` is told once when nothing can be told any more, and once when it
// can again. Kept in iii's state, so a restart neither repeats it nor forgets that it was said.
import { Effect, Option, Schema } from "effect";
import { KeyValueStore } from "effect/persistence";
import { raise, saidOnce } from "iii-effect";

import { onCheckState, onDisruption, onWarning } from "./contracts.ts";

export type Kind = "disruptions" | "warnings";

const MINUTE_MS = 60_000;
/** How long ago the last look that worked may be before somebody is told. */
const QUIET_MS = 60 * MINUTE_MS;
/** And for how long looks must have failed: one that fails after a long interval is no trouble yet. */
const FAILING_MS = 30 * MINUTE_MS;

const WATCHED = {
  disruptions: { event: onDisruption.id, what: "disruptions on the railway" },
  warnings: { event: onWarning.id, what: "new storm and weather warnings" },
};

const Time = Schema.fromJsonString(Schema.Finite);
const Trouble = Schema.fromJsonString(
  Schema.Struct({ since: Schema.Finite, told: Schema.Boolean })
);

const readKey = (kind: Kind) => `read/${kind}`;
const troubleKey = (kind: Kind) => `trouble/${kind}`;
/** When a look last worked: a source that was read is not enough, a look can fail after that. */
const workedKey = (kind: Kind) => `worked/${kind}`;

const storeOf = <A>(schema: Schema.Codec<A, string>) =>
  KeyValueStore.KeyValueStore.pipe(
    Effect.map((store) => KeyValueStore.toSchemaStore(store, schema))
  );

/** Notes when a source was last read; a state worker that doesn't answer stops no answer. */
export const noteRead = (kind: Kind, at: number) =>
  Effect.gen(function* writeRead() {
    const store = yield* storeOf(Time);
    const before = yield* store.get(readKey(kind));
    if (Option.isNone(before) || before.value < at) {
      yield* store.set(readKey(kind), at);
    }
  }).pipe(saidOnce(`noting when the ${kind} were read`), Effect.asVoid);

/** When a source was last read, as an ISO time; null when that isn't known. */
export const lastRead = (kind: Kind) =>
  storeOf(Time).pipe(
    Effect.flatMap((store) => store.get(readKey(kind))),
    saidOnce(`reading when the ${kind} were read`),
    Effect.map((found) =>
      Option.match(Option.flatten(found), {
        onNone: () => null,
        onSome: (at) => new Date(at).toISOString(),
      })
    )
  );

const WHY = new Map<string | undefined, string>([
  ["SourceRefused", "the public service refuses to answer"],
  ["SourceUnavailable", "the public service doesn't answer"],
  [
    "UnexpectedAnswer",
    "the public service's answer is too large or not in the form this worker knows",
  ],
]);

/** Why a look found out nothing, in this worker's own words: a service's text stays out of events. */
export const whyOf = (failure: { readonly _tag?: string }): string =>
  WHY.get(failure._tag) ?? "something failed inside iii";

export interface NoLook {
  readonly why: string;
  /** Known to be long over, as a list that stands still: said at the first look, not after an hour. */
  readonly settled?: boolean;
}

const tell = (
  kind: Kind,
  state: { readonly since: number; readonly why: string | null }
) =>
  Effect.gen(function* tellState() {
    const { event, what } = WATCHED[kind];
    const last = yield* lastRead(kind);
    const since = new Date(state.since).toISOString();
    const working = state.why === null;
    return yield* raise(onCheckState, {
      event_id: `${event} ${since} ${working ? "works" : "fails"}`,
      failing_since: since,
      last_read: last,
      text: working
        ? `iii can tell of ${what} again. What is new since the last look and still applies is raised on its own.`
        : `iii can't tell of ${what} at the moment: ${state.why}. This says nothing about whether there are any.`,
      watches: event,
      working,
    }).pipe(saidOnce(`raising ${onCheckState.id}`), Effect.map(Option.isSome));
  });

/** What one look found out: `trouble` says why nothing, null that it worked. */
export const noteLook = (kind: Kind, now: number, trouble: NoLook | null) =>
  Effect.gen(function* noteLookOnce() {
    const store = yield* storeOf(Trouble);
    const before = Option.getOrUndefined(yield* store.get(troubleKey(kind)));
    const times = yield* storeOf(Time);
    if (trouble === null) {
      yield* times.set(workedKey(kind), now);
      const said =
        before?.told !== true ||
        (yield* tell(kind, { since: before.since, why: null }));
      if (before !== undefined && said) {
        yield* store.remove(troubleKey(kind));
      }
      return;
    }
    const since = before?.since ?? now;
    const worked = yield* times.get(workedKey(kind));
    const quiet = now - Option.getOrElse(worked, () => since);
    const due =
      trouble.settled === true ||
      (now - since >= FAILING_MS && quiet >= QUIET_MS);
    const told =
      before?.told === true ||
      (due && (yield* tell(kind, { since, why: trouble.why })));
    if (before === undefined || before.told !== told) {
      yield* store.set(troubleKey(kind), { since, told });
    }
  }).pipe(saidOnce(`noting how checking ${kind} goes`), Effect.asVoid);

/** Forgets a trouble nobody is left to hear the end of. */
export const forgetTrouble = (kind: Kind) =>
  Effect.gen(function* forgetTroubleOnce() {
    const store = yield* storeOf(Trouble);
    if (Option.isSome(yield* store.get(troubleKey(kind)))) {
      yield* store.remove(troubleKey(kind));
    }
  });
