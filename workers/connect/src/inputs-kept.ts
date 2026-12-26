// What connect still has to delete of the inputs it keeps: a list of its own, one note for each secret,
// by its name. A value given for one person is noted before it is written, and any other once the store
// did not delete it. A note goes only when the store said that the secret is gone. So connect finds what
// is over or was left behind without asking the store for names, and deletes nothing it did not store.
import { Effect, Option, Schema } from "effect";
import { sayOnChange } from "iii-effect";

import { everyAccountOf, now } from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { aheadOf, keptUnder } from "./inputs-ahead.ts";
import { collection } from "./records.ts";
import { TokenStore } from "./token-store.ts";
import { changingAccount } from "./web-links.ts";

const KeptNote = Schema.Struct({
  account: Schema.String,
  /** The input, as service:name. */
  input: Schema.String,
  is_for_one: Schema.Boolean,
  /** The suite the account belongs to. */
  service: Schema.String,
  since: Schema.String,
});
type Note = typeof KeptNote.Type;

const notes = collection("connect.inputs-kept", KeptNote);

/** An input connect keeps: whose, which (service:name), and whether it is for one person. */
export interface KeptInput {
  readonly input: string;
  readonly isForOne: boolean;
  readonly record: Pick<AccountRecord, "account" | "service">;
}

const nameOf = ({ input, isForOne, record }: KeptInput) =>
  keptUnder(record.account, input, isForOne);

/** Notes a value before it is written, so that it is found again whatever comes of the write. */
export const noteKept = Effect.fnUntraced(function* noteKept(kept: KeptInput) {
  yield* notes.set(nameOf(kept), {
    account: kept.record.account,
    input: kept.input,
    is_for_one: kept.isForOne,
    service: kept.record.service,
    since: yield* now,
  });
});

/**
 * Deletes an input's secret, and then the note of it. One that is not there is deleted already:
 * iii's secrets worker refuses to delete such a name unless the manager token comes with it, which
 * connect does not always have. Where the store cannot say, the deletion itself decides.
 */
export const deleteKept = Effect.fnUntraced(function* deleteKept(
  kept: KeptInput
) {
  const name = nameOf(kept);
  const store = yield* TokenStore;
  const isGone = yield* store.readersOf(name).pipe(
    Effect.map(Option.isNone),
    Effect.catchTag("TokenStoreFailed", () => Effect.succeed(false))
  );
  if (!isGone) {
    yield* store.remove(name);
  }
  yield* notes.remove(name);
});

/**
 * The same for one no account names any more, never failing: what the store does not delete now is
 * noted, and the regular look tries again until it is gone.
 */
export const letGo = (kept: KeptInput) =>
  deleteKept(kept).pipe(
    Effect.catchTag("TokenStoreFailed", () =>
      Effect.andThen(
        noteKept(kept),
        Effect.logWarning(
          `an input could not be deleted yet, and is tried again: ${kept.input}, ${kept.record.account}`
        )
      )
    ),
    Effect.catchCause((cause) =>
      Effect.logWarning("what became of an input was not noted", cause)
    )
  );

/** While nothing is given, sent or removed for the suite; one whose service is gone has nobody to wait for. */
export const whileHeld =
  (suite: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    changingAccount(suite)(Effect.exit(effect)).pipe(
      Effect.catchTag("UnknownService", () => Effect.exit(effect)),
      Effect.flatten
    );

/**
 * Another connect may have noted one and not said so on the account yet, as during an update. The two
 * share no lock, so one that is given in the very milliseconds in which the other deletes what was
 * there before can go with it: the request is then refused unsent, and it has to be given again.
 */
const JUST_NOW_MS = 2 * 60 * 1000;

const ended = (note: Note) =>
  Effect.gen(function* endedNow() {
    const accounts = yield* everyAccountOf(note.service);
    // An account of that suite that does not read could be the one that names it.
    if (Option.isNone(accounts)) {
      return "unread" as const;
    }
    const at = yield* now;
    const record = accounts.value.find(
      ({ account }) => account === note.account
    );
    const kept: KeptInput = {
      input: note.input,
      isForOne: note.is_for_one,
      record: note,
    };
    if (note.is_for_one) {
      if (record && aheadOf(record, note.input, at)?.given === true) {
        return "kept" as const;
      }
    } else if (record?.inputs?.includes(note.input) === true) {
      // Given again since: the account's own, which goes with it.
      yield* notes.remove(nameOf(kept));
      return "kept" as const;
    }
    if (Date.parse(at) - Date.parse(note.since) < JUST_NOW_MS) {
      return "kept" as const;
    }
    return yield* deleteKept(kept).pipe(
      Effect.as("gone" as const),
      Effect.catchTag("TokenStoreFailed", () =>
        Effect.succeed("silent" as const)
      )
    );
  });

/** What connect's log says works or fails, once for each change. */
const DELETING = "deleting the inputs no account names any more";

/** Deletes what is noted and no account names; of a suite with an account that does not read, nothing. */
export const deleteUnnamed = Effect.gen(function* deleteUnnamed() {
  const came: string[] = [];
  for (const note of yield* notes.list) {
    came.push(yield* ended(note).pipe(whileHeld(note.service)));
  }
  let failure: string | undefined;
  if (came.includes("unread")) {
    failure =
      "an account's record does not read, and it could name one of them";
  } else if (came.includes("silent")) {
    failure = "the secret store did not delete one";
  }
  yield* sayOnChange(DELETING, failure);
});
