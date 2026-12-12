/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What a person chose about a sign-in's AWS accounts, kept in iii's state per sign-in: which are
// production (by account id, so a rename keeps it), the default target, and the last listing of
// accounts and roles the portal gave. Nothing here is a credential.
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
  /** Who the sign-in was at AWS when these were saved: a later one under the same name starts over. */
  identity: Schema.optionalKey(Schema.String),
  marks: Schema.Record(Schema.String, Schema.Boolean),
  refreshed_at: Schema.optionalKey(Schema.String),
  /** When the listing was last written, by a full read or a role correction. */
  changed_at: Schema.optionalKey(Schema.String),
  /** Changes saved but not yet raised as aws::on-accounts-changed: raised on the next save. */
  unannounced: Schema.optionalKey(Schema.Array(Changed)),
});
export type Saved = typeof Saved.Type;

export const EMPTY: Saved = { accounts: [], marks: {} };

const codec = Schema.fromJsonString(Schema.toCodecJson(Saved));
const decode = Schema.decodeUnknownOption(codec);
const encode = Schema.encodeSync(codec);

const keyOf = (signIn: string) => `choices/${signIn}`;

const unavailable = (error: { readonly message: string }) =>
  new ServiceUnavailable({
    reason: `iii's state worker did not answer: ${error.message}`,
    service: "aws",
  });

const unreadable = (signIn: string) =>
  new ServiceUnavailable({
    reason: `the saved choices of ${signIn} in iii's state (scope ${SCOPE}, key ${keyOf(signIn)}) do not read as this worker's; they are left as they are. Fix or remove the key, then try again`,
    service: "aws",
  });

/** Most lost compare-and-set races before giving up, as the state adapter allows. */
const MOST_ATTEMPTS = 100;

/** Saved text as this worker reads it: nothing saved is nothing chosen yet. */
const readSaved = (signIn: string, text: string | undefined) =>
  text === undefined
    ? Effect.succeed(EMPTY)
    : Option.match(decode(text), {
        onNone: () => Effect.fail(unreadable(signIn)),
        onSome: Effect.succeed,
      });

/** What state's compare-and-set says is saved now: text, or nothing (absent or null). */
const currentText = Schema.decodeUnknownOption(Schema.NullishOr(Schema.String));

/** What is saved for a sign-in; nothing saved is nothing chosen yet. Unreadable data is refused. */
export const load = (signIn: string) =>
  KeyValueStore.KeyValueStore.pipe(
    Effect.flatMap((kv) => kv.get(keyOf(signIn))),
    Effect.mapError(unavailable),
    Effect.flatMap((text) => readSaved(signIn, text))
  );

/**
 * Change what is saved for a sign-in, losing no concurrent change: one read, then state's
 * compare-and-set against it (against nothing, for the first write); a lost race starts again
 * from the value that won. `change` may run more than once, so it stays pure. Nothing is written
 * when it changes nothing, and data that does not read is refused, never overwritten. Returns
 * what is saved.
 */
export const update = (signIn: string, change: (saved: Saved) => Saved) =>
  Effect.gen(function* updating() {
    const kv = yield* KeyValueStore.KeyValueStore;
    let stored: string | undefined = yield* kv
      .get(keyOf(signIn))
      .pipe(Effect.mapError(unavailable));
    for (let attempt = 0; attempt < MOST_ATTEMPTS; attempt += 1) {
      const before = yield* readSaved(signIn, stored);
      const next = change(before);
      const text = encode(next);
      if (text === stored) {
        return next;
      }
      const write = { key: keyOf(signIn), scope: SCOPE, value: text };
      const swap = yield* call(
        stateSwap,
        stored === undefined ? write : { ...write, expected: stored }
      ).pipe(Effect.mapError(unavailable));
      if (swap.swapped) {
        return next;
      }
      const current = currentText(swap.current);
      if (Option.isNone(current)) {
        return yield* unreadable(signIn);
      }
      stored = current.value ?? undefined;
    }
    return yield* unavailable({
      message: "the saved choices kept changing; try again",
    });
  });
