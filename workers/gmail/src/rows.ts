// What the durable workflows (scheduled sends, snoozes) keep for listing: one row per run in a
// state scope of iii's state worker. A waiting row is moved on once, by compare-and-set: by the
// run when its time comes, or by a cancel before that, never both.
import { randomBytes } from "node:crypto";

import { ServiceUnavailable } from "connect/contracts";
import {
  Context,
  Effect,
  Layer,
  Option,
  Schedule,
  Schema,
  Struct,
} from "effect";
import { sayOnChange } from "iii-effect";
import { Owner } from "iii-effect-adapters/owner";
import type { Journal } from "iii-effect-workflow/journal";
import { makeStateJournal } from "iii-effect-workflow/journal";
import { CallFailed } from "iii-effect/contract";

import manifest from "../package.json" with { type: "json" };
import { InvalidTime } from "./scheduled-contracts.ts";
import { momentOf } from "./times.ts";

/** The state worker away is ServiceUnavailable to a caller, like Google away. */
export const unavailable = (failure: CallFailed) =>
  new ServiceUnavailable({
    reason: `iii's state worker did not answer: ${failure.message}`,
    service: "gmail",
  });

/** A row's id: 16 hex characters. */
export const newId = () => randomBytes(8).toString("hex");

/** Rounds a compare-and-set may lose before it is taken for a fault. */
const MOST_ROUNDS = 20;

export interface Row {
  readonly id: string;
  readonly account: string;
  readonly status: string;
}

// The workflow reads these rows to decide whether to act. Saving its clock
// does not save them. Share one journal and its claims for the worker's lifetime.
export class ScheduleJournal extends Context.Service<
  ScheduleJournal,
  Journal
>()("gmail/ScheduleJournal") {}

export const scheduleJournal = Layer.effect(
  ScheduleJournal,
  makeStateJournal({
    base: "gmail",
    flush: true,
    retryFor: "5 seconds",
    timeout: "10 seconds",
    worker: manifest.name,
  })
);

// Whose the row is, beside what the lists show: what tells a removed account from a renamed one.
// Rows from before it was kept have none.
const Owned = Schema.Struct({ owner: Owner });
const ownerIn = Schema.decodeUnknownOption(Owned);

const asFields = Schema.decodeUnknownSync(
  Schema.Record(Schema.String, Schema.Unknown)
);

/** The rows of one state scope, decoded with `schema`; rows that do not decode are skipped. */
export const rowsIn = <A extends Row>(
  scope: string,
  schema: Schema.Codec<A, unknown>
) => {
  const decode = Schema.decodeUnknownOption(schema);
  const raw = { codec: Schema.toCodecJson(Schema.Unknown) };
  const slot = (key: string) => ({ key, scope });
  return {
    get: (id: string) =>
      ScheduleJournal.pipe(
        Effect.flatMap((store) => store.get(raw, slot(id))),
        Effect.map(Option.flatMap(decode))
      ),
    list: (filter: {
      account?: string | undefined;
      open: (row: A) => boolean;
      all?: boolean | undefined;
    }) =>
      ScheduleJournal.pipe(
        Effect.flatMap((store) => store.list(raw, scope)),
        Effect.mapError(unavailable),
        Effect.map((values) =>
          values
            .flatMap((value) => {
              const row = decode(value);
              return row._tag === "Some" ? [row.value] : [];
            })
            .filter(
              (row) =>
                (filter.account === undefined ||
                  row.account === filter.account) &&
                (filter.all === true || filter.open(row))
            )
        )
      ),
    /** Whose one row is; undefined for one from before that was kept. */
    ownerOf: (id: string) =>
      ScheduleJournal.pipe(
        Effect.flatMap((store) => store.get(raw, slot(id))),
        Effect.map((stored) =>
          stored.pipe(Option.flatMap(ownerIn), Option.getOrUndefined)
        ),
        Effect.map((owned) => owned?.owner)
      ),
    /** Every row, with whose it is. One that cannot be read is said, since nothing deletes it. */
    entries: Effect.gen(function* readEntries() {
      const store = yield* ScheduleJournal;
      const values = yield* store.list(raw, scope);
      const found = values.flatMap((value) => {
        const row = Option.getOrUndefined(decode(value));
        const owner = Option.getOrUndefined(ownerIn(value))?.owner;
        return row === undefined ? [] : [{ owner, row }];
      });
      const unread = values.length - found.length;
      yield* sayOnChange(
        `the rows of ${scope}`,
        unread === 0
          ? undefined
          : `${unread} cannot be read, so they are neither listed nor deleted`
      );
      return found;
    }),
    put: (row: A, owner: Owner | undefined) =>
      Effect.gen(function* putRow() {
        const store = yield* ScheduleJournal;
        if (
          Option.isSome(
            yield* store.create(
              raw,
              slot(row.id),
              owner === undefined ? row : { ...row, owner }
            )
          )
        ) {
          return yield* new CallFailed({
            code: "row_exists",
            functionId: `${manifest.name}::state::compare-and-set`,
            message: "The schedule id is already in use",
          });
        }
      }),
    remove: (id: string) =>
      ScheduleJournal.pipe(Effect.flatMap((store) => store.remove(slot(id)))),
    /**
     * Move a row on by compare-and-set: `decide` sees the row as it is stored and answers the
     * next row, or undefined to leave it. The comparison is against the stored value itself, not
     * its decoded copy, so a key this version does not know never makes it fail. Answers the row
     * as it ends up and whether this call moved it.
     */
    move: (id: string, decide: (row: A) => A | undefined) =>
      Effect.gen(function* move() {
        const store = yield* ScheduleJournal;
        for (let round = 0; round < MOST_ROUNDS; round += 1) {
          const stored = Option.getOrUndefined(yield* store.get(raw, slot(id)));
          const row = decode(stored);
          if (row._tag === "None") {
            return { moved: false, row: undefined };
          }
          const next = decide(row.value);
          if (next === undefined) {
            return { moved: false, row: row.value };
          }
          // Keys a newer version stored, which this one's schema drops, are kept; one this version
          // knows and the next row leaves out is gone.
          const value = {
            ...Struct.omit(asFields(stored), Object.keys(row.value)),
            ...next,
          };
          if (yield* store.swap(raw, slot(id), stored, value)) {
            return { moved: true, row: next };
          }
        }
        // Another writer won every round: nothing here writes that often, so it is a fault.
        return yield* Effect.die(
          new Error(`row ${id} of ${scope} kept changing under compare-and-set`)
        );
      }),
  };
};

/** A strict ISO 8601 time with its offset, as an ISO time in UTC. */
export const timeOf = (field: string, text: string) => {
  const moment = momentOf(text);
  return moment === null
    ? Effect.fail(
        new InvalidTime({
          reason: `${field} needs an ISO 8601 time with its offset, such as 2026-12-24T08:00:00+01:00`,
        })
      )
    : Effect.succeed(moment.iso);
};

/** How long until a time; zero when it is past. */
export const untilTime = (iso: string) =>
  Math.max(0, Date.parse(iso) - Date.now());

/**
 * Retries a state call through an outage, every 5 seconds for 3 minutes: longer than the workflow
 * journal's own minute, so a run that outlives the outage also outlives these calls.
 */
export const throughOutage = Schedule.max([
  Schedule.spaced("5 seconds"),
  Schedule.during("3 minutes"),
]);

/** Gmail retries: 2, 4, 8 and 16 seconds, about half a minute. */
export const throughGmail = Schedule.max([
  Schedule.exponential("2 seconds"),
  Schedule.recurs(4),
]);

const LOST = new Set(["ServiceUnavailable", "UnexpectedAnswer", "CallFailed"]);

/** A failure worth asking again: the answer was lost, or Gmail is briefly unwell (429, 5xx). */
export const passing = (failure: {
  readonly _tag: string;
  readonly by?: string;
  readonly status?: number;
}): boolean =>
  LOST.has(failure._tag) ||
  // connect has not got the worker's new description yet, as right after an update.
  failure._tag === "ToolNotListed" ||
  // Google's own tools say it so, of a call that did nothing.
  (failure._tag === "ToolRefused" && failure.by === "limit") ||
  (failure._tag === "ServiceRefused" &&
    (failure.status === 429 || (failure.status ?? 0) >= 500));
