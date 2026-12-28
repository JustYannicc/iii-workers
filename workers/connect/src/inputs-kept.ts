// What connect still has to delete of the inputs it keeps: a list of its own, one note for each secret,
// by its name. A value given for one person is noted before it is written, and any other once the store
// did not delete it. A note goes only when the store said that the secret is gone. So connect finds what
// is over or was left behind without asking the store for names, and deletes nothing it did not store.
import { Effect, Option, Schema } from "effect";
import { sayOnChange } from "iii-effect";

import { everyAccountOf, now } from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import {
  aheadOf,
  isPast,
  keptUnder,
  SLACK_MS,
  untilFrom,
} from "./inputs-ahead.ts";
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

const noteOf = (
  { input, isForOne, record }: KeptInput,
  since: string
): Note => ({
  account: record.account,
  input,
  is_for_one: isForOne,
  service: record.service,
  since,
});

/** Notes a value before it is written, so that it is found again whatever comes of the write. */
export const noteKept = Effect.fnUntraced(function* noteKept(kept: KeptInput) {
  yield* notes.set(nameOf(kept), noteOf(kept, yield* now));
});

/**
 * Begins an older note of an input for nobody anew before the input is written again: a look of another
 * connect then waits for the account to say so, as with a new note. Without one nothing is noted.
 */
export const noteAgain = Effect.fnUntraced(function* noteAgain(
  kept: KeptInput
) {
  const at = yield* now;
  yield* notes.modify(nameOf(kept), () => Option.some(noteOf(kept, at)));
});

const noteUnlessNoted = Effect.fnUntraced(function* noteUnlessNoted(
  kept: KeptInput
) {
  yield* notes.create(nameOf(kept), noteOf(kept, yield* now));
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
        // The note of one for one person says since when it was given: its hour does not begin anew.
        kept.isForOne ? noteUnlessNoted(kept) : noteKept(kept),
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
 * share no lock, and the store deletes a name whatever it holds by then. So an input that is given in the
 * very milliseconds between the other's reading of its note and its delete can go with what was there
 * before: the request is then refused unsent, and it has to be given again. One that an answer brought
 * (`captures`) cannot be typed: the service has to give it anew. It takes two connects at once, and a
 * note that is due: of a value for one person that was over, or of an input the store did not delete before.
 */
const JUST_NOW_MS = 2 * 60 * 1000;

const deleted = (kept: KeptInput) =>
  deleteKept(kept).pipe(
    Effect.as("gone" as const),
    Effect.catchTag("TokenStoreFailed", () => Effect.succeed("silent" as const))
  );

const ended = (listed: Note) =>
  Effect.gen(function* endedNow() {
    // As it stands now: it may have been given anew since the list was read.
    const found = yield* notes.get(
      keptUnder(listed.account, listed.input, listed.is_for_one)
    );
    if (Option.isNone(found)) {
      return "gone" as const;
    }
    const note = found.value;
    const kept: KeptInput = {
      input: note.input,
      isForOne: note.is_for_one,
      record: note,
    };
    const at = yield* now;
    // Noted at each giving, before the hour of it begins: once that is over no request can use the
    // value, whatever an account says of it. Nor when it was noted by a clock that was ahead.
    if (note.is_for_one && isPast(untilFrom(note.since), at)) {
      return yield* deleted(kept);
    }
    const accounts = yield* everyAccountOf(note.service);
    // An account of that suite that does not read could be the one that names it.
    if (Option.isNone(accounts)) {
      return "unread" as const;
    }
    const record = accounts.value.find(
      ({ account }) => account === note.account
    );
    if (note.is_for_one) {
      if (record && aheadOf(record, note.input, at)?.given === true) {
        return "kept" as const;
      }
    } else if (record?.inputs?.includes(note.input) === true) {
      // Given again since: the account's own, which goes with it.
      yield* notes.remove(nameOf(kept));
      return "kept" as const;
    }
    const age = Date.parse(at) - Date.parse(note.since);
    if (age >= -SLACK_MS && age < JUST_NOW_MS) {
      return "kept" as const;
    }
    return yield* deleted(kept);
  });

/** What connect's log says works or fails, once for each change. */
const DELETING = "deleting the inputs no account names any more";

/**
 * Deletes what is noted and no account names, and what was given for one person more than an hour ago. Of
 * a suite with an account that does not read, only the second.
 */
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
