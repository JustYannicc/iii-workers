// What the worker and the process that reads 1Password say to each other.
import { Schema } from "effect";

import { AskedParts, Listed, Released } from "./contracts.ts";
import { PROBLEMS } from "./problems.ts";
import type { Problem } from "./problems.ts";

/** The longest a sign-in keeps 1Password open once it is unlocked. Both processes hold to it. */
export const SIGN_IN_MS = 180_000;

const Find = Schema.Struct({
  account: Schema.String,
  op: Schema.Literal("find"),
  origin: Schema.String,
  version: Schema.String,
});

const Release = Schema.Struct({
  id: Schema.String,
  op: Schema.Literal("release"),
  /** Where the sign-in is now: a site may go on at another of its hosts. */
  origin: Schema.String,
  parts: AskedParts,
});

const AskSchema = Schema.Union([Find, Release]);
export type Ask = typeof AskSchema.Type;
export type ReleaseAsk = typeof Release.Type;

const isProblem = (text: string): text is Problem => text in PROBLEMS;

const ReplySchema = Schema.Union([
  Listed,
  Schema.Struct({
    /** What 1Password said when it did not open. Said before anything of the account was read. */
    detail: Schema.optionalKey(Schema.String),
    problem: Schema.String.pipe(Schema.refine(isProblem)),
  }),
  Schema.Struct({ released: Released }),
]);
export type Reply = typeof ReplySchema.Type;

/** A question with its number, so that an answer that comes late is never taken for the next one's. */
export const Asked = Schema.Struct({ ask: AskSchema, number: Schema.Int });

export const Answered = Schema.Struct({
  number: Schema.Int,
  /** Missing in the word that the person has unlocked 1Password, which comes before the answer. */
  reply: Schema.optionalKey(ReplySchema),
});
