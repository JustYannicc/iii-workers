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

/** What a private mark starts with, so that one is never signed again. */
const SIGNED = "~";
const signed = (key: string) => (digest: string) =>
  digest.startsWith(SIGNED)
    ? digest
    : `${SIGNED}${createHmac("sha256", key).update(digest).digest("hex")}`;

/** Of a digest, so what a feed was known by while public becomes what it is known by as private. */
const keyed =
  (key: string): Mark =>
  (...parts) =>
    signed(key)(digestOf(...parts));

/** The key of the private marks, made when there is none. */
const marksKey = Effect.gen(function* keyOfMarks() {
  const kept = yield* heldSecret(NAME);
  return Option.isSome(kept)
    ? kept.value
    : yield* keepNew(NAME, randomBytes(32).toString("hex"));
});

/** Turns a public mark into the private one of the same thing, and leaves a private one alone. */
export const keyedDigest = marksKey.pipe(Effect.map(signed));

/** The mark a feed's things are known by. */
export const markFor = (isPrivate: boolean) =>
  isPrivate ? marksKey.pipe(Effect.map(keyed)) : Effect.succeed(digestOf);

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
