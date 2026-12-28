// Copies of keys from the person's password vault, each made for a function of one other worker that
// takes a key by reference. A copy is no account and no delivery: that worker alone can read it and
// deletes it once it was used, and connect deletes what is left after a day or once the person
// turned copying off, or finding their keys with it.
//
// Connect remembers each copy it made, never its value, and replaces and deletes only those: the
// record says which secret it was, so one somebody else keeps under such a name since is left alone.
// The record comes first and the secret after it, so a restart in between leaves nothing that nobody
// deletes. iii's secrets worker makes a secret only with whoever makes it among its readers:
// connect is one until it hands the copy over.
import { Clock, Effect, Option, Schema, Semaphore } from "effect";
import type { Redacted } from "effect";
import { call } from "iii-effect";
import { listKeys } from "onepassword/contracts";

import { now } from "./accounts.ts";
import { fingerprintOf, holdsOurs } from "./delivery-secrets.ts";
import { signInFailed, tokenStoreFailed } from "./failures.ts";
import { collection } from "./records.ts";
import { say } from "./said.ts";
import { COPY_PREFIX } from "./secret-names.ts";
import { TokenStore } from "./token-store.ts";

/** How long a copy waits to be used. */
const KEPT_FOR_MS = 24 * 60 * 60_000;

/** The longest name iii's secrets worker takes. */
const MOST_NAME_LENGTH = 128;

const CopyRecord = Schema.Struct({
  /** Its worker alone reads it and its caller was told of it: absent on one cut short before. */
  handed_over: Schema.optionalKey(Schema.Literal(true)),
  made_at: Schema.String,
  /** Which secret it is, once it was made: absent for the moment before. */
  mark: Schema.optionalKey(
    Schema.Struct({ created_at: Schema.String, fingerprint: Schema.String })
  ),
  secret: Schema.String,
  worker: Schema.String,
  /** A keyed fingerprint of what connect writes there, for that moment. */
  written: Schema.String,
});
type Copy = typeof CopyRecord.Type;

/** The copies connect made, by their name in lower case. */
export const vaultCopies = collection("connect.vault-copies", CopyRecord);

const lock = Semaphore.makeUnsafe(1);

/** Alone, and to its end once it began: a record and its secret change together. */
const oneAtATime = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Semaphore.withPermits(lock, 1)(Effect.uninterruptible(effect));

const keyOf = (secret: string) => secret.toLowerCase();

/** The words of an item's title as a secret's name can hold them; none when it has other signs. */
export const plainTitle = (title: string): string | undefined => {
  const plain = title.trim().replaceAll(/\s+/gu, "-");
  return /^[A-Za-z0-9_.-]+$/u.test(plain) ? plain : undefined;
};

/** The name of the copy of an item for a worker, or why it can have none. */
export const copyNameOf = (worker: string, title: string) => {
  const plain = plainTitle(title);
  const name = `${COPY_PREFIX}${worker}.${plain ?? ""}`;
  return plain === undefined || name.length > MOST_NAME_LENGTH
    ? Effect.fail(signInFailed("key", say("vault-keys.copy-title")))
    : Effect.succeed(name);
};

/** Whether what is stored under a copy's name is the copy connect made. */
const isOurs = Effect.fnUntraced(function* isOurs(copy: Copy) {
  if (copy.mark === undefined) {
    // Not handed over yet, so connect can still read what it wrote.
    const access = yield* (yield* TokenStore).access(copy.secret);
    return access === "readable" && Option.isSome(yield* holdsOurs(copy));
  }
  const { created_at, fingerprint } = copy.mark;
  return Option.exists(
    yield* (yield* TokenStore).markOf(copy.secret),
    (found) =>
      found.created_at === created_at && found.fingerprint === fingerprint
  );
});

/**
 * Deletes a copy, if it is still the one connect made, and forgets it. The secrets worker deletes by
 * name alone, so one that somebody puts there between the look and the deletion goes too: only that
 * worker could close this, by deleting a secret only while it has the mark it was asked about.
 */
const drop = Effect.fnUntraced(function* drop(copy: Copy) {
  if (yield* isOurs(copy)) {
    yield* (yield* TokenStore).remove(copy.secret);
  }
  yield* vaultCopies.remove(keyOf(copy.secret));
});

/** What the vault's worker answers while the person has not turned copying on, or no finding at all. */
export const NOT_OFFERED: ReadonlySet<string> = new Set([
  "COPIES_NOT_OFFERED",
  "KEYS_NOT_OFFERED",
]);

const taken = () => signInFailed("key", say("vault-keys.copy-taken"));

/** Deleted by somebody while it was made. */
const gone = () =>
  tokenStoreFailed("save a sign-in", say("token-store.no-answer"));

/**
 * Keeps what `read` answers under `secret` for `worker` alone, in place of an earlier copy of connect's.
 * Answers until when it waits. A secret connect did not make is never written over. The vault is asked
 * for the value here, where nothing is swept: it refuses once copying is off, so none is made right
 * after all of them were deleted for that.
 */
export const makeCopy = Effect.fn("connect.makeVaultCopy")(function* makeCopy<
  E,
  R,
>(
  secret: string,
  worker: string,
  read: Effect.Effect<Redacted.Redacted, E, R>
) {
  const store = yield* TokenStore;
  const value = yield* read;
  const before = yield* vaultCopies.get(keyOf(secret));
  if (Option.isSome(before)) {
    yield* drop(before.value);
  }
  // The store refuses to write over a secret connect may not read as it refuses any other call.
  if (Option.isSome(yield* store.markOf(secret))) {
    return yield* taken();
  }
  const made_at = yield* now;
  const copy = {
    made_at,
    secret,
    worker,
    written: yield* fingerprintOf(value),
  };
  yield* vaultCopies.set(keyOf(secret), copy);
  if (!(yield* store.write(secret, value, Option.none(), [worker]))) {
    yield* vaultCopies.remove(keyOf(secret));
    return yield* taken();
  }
  const mark = yield* store.markOf(secret);
  if (Option.isNone(mark)) {
    return yield* gone();
  }
  const marked = { ...copy, mark: mark.value };
  yield* vaultCopies.set(keyOf(secret), marked);
  if (!(yield* store.handOver(secret, worker))) {
    return yield* gone();
  }
  yield* vaultCopies.set(keyOf(secret), { ...marked, handed_over: true });
  return new Date(Date.parse(made_at) + KEPT_FOR_MS).toISOString();
}, oneAtATime);

/**
 * Whether the person turned copying off. An answer that does not say it is on is a no, as from a vault's
 * worker from before that setting; one that does not come, or any other refusal, says nothing.
 * 1Password is not asked for it.
 */
const isOfferedNoMore = call(
  listKeys,
  { without_keys: true },
  { timeout: "10 seconds" }
).pipe(
  Effect.map((answer) =>
    "error" in answer
      ? NOT_OFFERED.has(answer.error.code)
      : answer.copies !== true
  )
);

/**
 * Whether nobody will use a copy any more. One that was handed over and is gone was used, or somebody
 * deleted it. Of one cut short before that nobody was told; where its secret is not there it may
 * still arrive, the store being slow to answer, so its record waits for it.
 */
const isDone = (copy: Copy) => {
  if (copy.handed_over === true) {
    return isOurs(copy).pipe(Effect.map((ours) => !ours));
  }
  return copy.mark === undefined
    ? TokenStore.pipe(
        Effect.flatMap((store) => store.markOf(copy.secret)),
        Effect.map(Option.isSome)
      )
    : Effect.succeed(true);
};

/** What connect's log says works or fails, once for each change. */
export const DELETING_COPIES = "Deleting copies of vault keys";

/**
 * Forgets the copies that were used, and deletes those that were cut short, those nobody used within
 * a day, and all of them once the person turned copying off. One that cannot be deleted stops none of
 * the others, and fails the whole at the end.
 */
export const sweepVaultCopies = Effect.gen(function* sweep() {
  const all = yield* vaultCopies.list;
  if (all.length === 0) {
    return;
  }
  const at = yield* Clock.currentTimeMillis;
  const isOver = ({ made_at }: Copy) => at - Date.parse(made_at) >= KEPT_FOR_MS;
  const judged = yield* Effect.all(
    all.map((copy) =>
      isDone(copy).pipe(
        Effect.map((done) => ({ copy, goes: done || isOver(copy) }))
      )
    )
  );
  const over = judged.flatMap(({ copy, goes }) => (goes ? [copy] : []));
  const waiting = judged.flatMap(({ copy, goes }) => (goes ? [] : [copy]));
  const dropped = yield* Effect.exit(
    Effect.validate(over, drop, { discard: true })
  );
  // Asked only while a copy waits.
  if (waiting.length > 0 && (yield* isOfferedNoMore)) {
    yield* Effect.validate(waiting, drop, { discard: true });
  }
  yield* dropped;
}).pipe(oneAtATime, Effect.withSpan("connect.sweepVaultCopies"));
