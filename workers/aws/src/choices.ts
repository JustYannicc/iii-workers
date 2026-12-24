/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What a person chose about a sign-in's AWS accounts, kept in iii's state per sign-in: which are
// production (by AWS account id), the default target, and the last listing of accounts and roles
// the portal gave. Kept under the id connect gave the sign-in, which a rename leaves as it is; an
// earlier version kept them under its name, and those are taken over here. Nothing is a credential.
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { KeyValueStore } from "effect/persistence";
import * as Schema from "effect/Schema";
import { call } from "iii-effect";
import { stateSwap } from "iii-effect/state";

import {
  ServiceUnavailable,
  Target,
  AwsAccountId,
  RoleName,
} from "./shapes.ts";

/** The scope of iii's state the worker keeps its choices in. */
export const SCOPE = "aws";

/** A change of assignments, as aws::on-accounts-changed carries it. */
export const Changed = Schema.Struct({
  accounts_added: Schema.Array(AwsAccountId),
  accounts_removed: Schema.Array(AwsAccountId),
  roles: Schema.Array(
    Schema.Struct({
      account_id: AwsAccountId,
      added: Schema.Array(RoleName),
      removed: Schema.Array(RoleName),
    })
  ),
  sign_in: Schema.String,
});
export type Changed = typeof Changed.Type;

const Listed = Schema.Struct({
  account_id: AwsAccountId,
  account_name: Schema.String,
  roles: Schema.Array(RoleName),
});
export type Listed = typeof Listed.Type;

export const Saved = Schema.Struct({
  accounts: Schema.Array(Listed),
  default: Schema.optionalKey(Target),
  marks: Schema.Record(Schema.String, Schema.Boolean),
  refreshed_at: Schema.optionalKey(Schema.String),
  /** When the listing was last written, by a full read or a role correction. */
  changed_at: Schema.optionalKey(Schema.String),
  /** Changes saved but not yet raised as aws::on-accounts-changed: raised on the next save. */
  unannounced: Schema.optionalKey(Schema.Array(Changed)),
});
export type Saved = typeof Saved.Type;

export const EMPTY: Saved = { accounts: [], marks: {} };

/** A sign-in as connect has it now. */
export interface SignIn {
  /** The account's own id at connect: a rename keeps it, a removal ends it. */
  readonly id: string;
  /** Its portal and when it was connected, which is how an earlier version told sign-ins apart. */
  readonly identity: string;
  readonly name: string;
}

/**
 * What an earlier version kept under a sign-in's name. `taken_over` is this version's: the entry's
 * choices are under the account's id. The earlier version reads past it and drops it when it
 * writes, so an entry without it holds something not taken over yet.
 */
const Named = Schema.Struct({
  ...Saved.fields,
  identity: Schema.optionalKey(Schema.String),
  taken_over: Schema.optionalKey(Schema.Boolean),
});

const savedJson = Schema.fromJsonString(Schema.toCodecJson(Saved));
const decode = Schema.decodeUnknownOption(savedJson);
const encode = Schema.encodeSync(savedJson);
const namedJson = Schema.fromJsonString(Schema.toCodecJson(Named));
const decodeNamed = Schema.decodeUnknownOption(namedJson);
const encodeNamed = Schema.encodeSync(namedJson);

const keyOf = ({ id }: SignIn) => `account/${id}`;

/** Where an earlier version kept them. Never `choices/` for ids: that version reads names there. */
const namedKeyOf = ({ name }: SignIn) => `choices/${name}`;

const unavailable = (error: { readonly message: string }) =>
  new ServiceUnavailable({
    reason: `iii's state worker did not answer: ${error.message}`,
    service: "aws",
  });

const unreadable = (key: string) =>
  new ServiceUnavailable({
    reason: `the saved choices in iii's state (scope ${SCOPE}, key ${key}) do not read as this worker's; they are left as they are. Fix or remove the key, then try again`,
    service: "aws",
  });

/** Most lost compare-and-set races before giving up, as the state adapter allows. */
const MOST_ATTEMPTS = 100;

/** The text at a key. A store that does not answer fails: it is never "nothing saved". */
const textAt = (key: string) =>
  KeyValueStore.KeyValueStore.pipe(
    Effect.flatMap((kv) => kv.get(key)),
    Effect.mapError(unavailable)
  );

/** Saved text as this worker reads it: nothing saved is nothing chosen yet. */
const readSaved = (key: string, text: string | undefined) =>
  text === undefined
    ? Effect.succeed(EMPTY)
    : Option.match(decode(text), {
        onNone: () => Effect.fail(unreadable(key)),
        onSome: Effect.succeed,
      });

/** What state's compare-and-set says is saved now: text, or nothing (absent or null). */
const currentText = Schema.decodeUnknownOption(Schema.NullishOr(Schema.String));

const swapAt = (key: string, stored: string | undefined, value: string) => {
  const write = { key, scope: SCOPE, value };
  return call(
    stateSwap,
    stored === undefined ? write : { ...write, expected: stored }
  ).pipe(Effect.mapError(unavailable));
};

/**
 * Change what is saved at a key, losing no concurrent change: one read, then state's
 * compare-and-set against it (against nothing, for the first write); a lost race starts again
 * from the value that won. `change` may run more than once, so it stays pure; it is told when
 * nothing is saved. Returns what is saved.
 */
const changeAt = (key: string, change: (saved: Saved | undefined) => Saved) =>
  Effect.gen(function* changing() {
    let stored = yield* textAt(key);
    for (let attempt = 0; attempt < MOST_ATTEMPTS; attempt += 1) {
      const before = yield* readSaved(key, stored);
      const next = change(stored === undefined ? undefined : before);
      const value = encode(next);
      if (value === stored) {
        return next;
      }
      const swap = yield* swapAt(key, stored, value);
      if (swap.swapped) {
        return next;
      }
      const current = currentText(swap.current);
      if (Option.isNone(current)) {
        return yield* unreadable(key);
      }
      stored = current.value ?? undefined;
    }
    return yield* unavailable({
      message: "the saved choices kept changing; try again",
    });
  });

type Marks = Saved["marks"];

/** Both sets of marks; where they differ on an account, it is production. */
const strictest = (one: Marks, other: Marks): Marks => ({
  ...one,
  ...other,
  ...Object.fromEntries(
    Object.entries(one).filter(([, production]) => production)
  ),
});

/**
 * Take over what an earlier version kept under the sign-in's name, when it was saved for this very
 * account (its portal and when it was connected). An entry of any other account under the name is
 * nobody's to take: it is left as it is. Normally that happens once. When the earlier version ran
 * again since, its entry is no longer marked as taken over, and its marks join the ones here.
 *
 * The choices are written before the entry is marked, so a stop in between only repeats this.
 */
const takeOver = (signIn: SignIn) =>
  Effect.gen(function* takingOver() {
    const namedKey = namedKeyOf(signIn);
    const text = yield* textAt(namedKey);
    if (text === undefined) {
      return;
    }
    const read = decodeNamed(text);
    if (Option.isNone(read)) {
      return yield* unreadable(namedKey);
    }
    const named = read.value;
    if (named.taken_over === true || named.identity !== signIn.identity) {
      return;
    }
    const { identity: _identity, taken_over: _taken, ...choices } = named;
    yield* changeAt(keyOf(signIn), (saved) =>
      saved === undefined
        ? choices
        : { ...saved, marks: strictest(saved.marks, choices.marks) }
    );
    // Lost only to another process marking it, or to the earlier version writing: then the next
    // read takes over what that one wrote.
    yield* swapAt(namedKey, text, encodeNamed({ ...named, taken_over: true }));
  });

/** What is saved for a sign-in; nothing saved is nothing chosen yet. Unreadable data is refused. */
export const load = (signIn: SignIn) =>
  Effect.gen(function* loading() {
    yield* takeOver(signIn);
    const key = keyOf(signIn);
    return yield* readSaved(key, yield* textAt(key));
  });

/**
 * Change what is saved for a sign-in, losing no concurrent change. Nothing is written when it
 * changes nothing, and data that does not read is refused, never overwritten. Returns what is
 * saved.
 */
export const update = (signIn: SignIn, change: (saved: Saved) => Saved) =>
  takeOver(signIn).pipe(
    Effect.andThen(changeAt(keyOf(signIn), (saved) => change(saved ?? EMPTY)))
  );
