// How a feed, an episode or a recording is known again without keeping what it is known by, since
// any of the three can be an address with the person's key in it. A public feed's marks are plain
// digests. A private one's are made with a key this worker keeps in iii's secrets, so nobody with
// the database alone can try guesses against them. Marks are for finding: no id is made of one.
import { createHash, createHmac, randomBytes } from "node:crypto";

import { Effect, Option } from "effect";

import { heldSecret, keepNew, sameness } from "./addresses.ts";

const NAME = "podcasts.marks-key";

export type Mark = (...parts: readonly unknown[]) => string;

export const digestOf: Mark = (...parts) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex");

const keyed =
  (key: string): Mark =>
  (...parts) =>
    createHmac("sha256", key).update(JSON.stringify(parts)).digest("hex");

/** The mark a feed's things are known by; a private feed's makes the key when there is none. */
export const markFor = (isPrivate: boolean) =>
  isPrivate
    ? Effect.gen(function* keyedMark() {
        const kept = yield* heldSecret(NAME);
        return keyed(
          Option.isSome(kept)
            ? kept.value
            : yield* keepNew(NAME, randomBytes(32).toString("hex"))
        );
      })
    : Effect.succeed(digestOf);

/** The mark of an address, whatever its spelling. */
export const alikeOf = (mark: Mark, address: string) => mark(sameness(address));

/**
 * The marks an address may be kept under: a public feed's, and a private one's once there is a key.
 * Public feeds need no secrets worker, so one that is away leaves only theirs. A private feed
 * cannot be followed then anyway, since its address could not be kept.
 */
export const knownMarks = heldSecret(NAME).pipe(
  // Swallowed on purpose: said above.
  Effect.orElseSucceed(() => Option.none<string>()),
  Effect.map((kept): readonly Mark[] => [
    digestOf,
    ...Option.toArray(kept).map((key) => keyed(key)),
  ])
);

/** Every mark any of these addresses may be kept under. */
export const alikesOf = (
  marks: readonly Mark[],
  addresses: readonly string[]
) =>
  addresses.flatMap((address) => marks.map((mark) => alikeOf(mark, address)));
