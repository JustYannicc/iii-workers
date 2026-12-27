/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// One GraphQL question that every GitLab can answer: a part it does not know, as an old or a free one
// does not, is left out and the rest is asked again, once. GraphQL refuses a whole query for one field.
// https://docs.gitlab.com/api/graphql/
import { UnexpectedAnswer } from "connect/service";
import { Effect, Schema } from "effect";
import { deskOf as readsDesk } from "item-pages";
import type { Who } from "item-pages";
import { ItemsFailed } from "item-pages/format";

import { maybe } from "../contracts.ts";
import { service } from "../service.ts";
import { deskOf } from "./desk.ts";

/** A part of a query that is worth asking without. */
export interface Part {
  readonly text: string;
  /** The names in it that a GitLab may not know: its fields and arguments. */
  readonly uses: readonly string[];
}

const Refusal = Schema.Struct({
  message: Schema.String,
  path: maybe(Schema.Array(Schema.Union([Schema.String, Schema.Int]))),
});
export type Refusal = typeof Refusal.Type;

/** The query costs more than this GitLab lets one cost. */
export class TooMuch extends Schema.TaggedError<TooMuch>()("TooMuch", {}) {}

const UNKNOWN = /doesn't exist on type|doesn't accept argument/u;
const MOST_LEFT_OUT = 12;
/** A tenth of the limit is left to what a person does. */
const LEAVES = 0.1;

const numberIn = (text: string | undefined) => {
  const value = Number(text);
  return text === undefined || text === "" || !Number.isFinite(value)
    ? undefined
    : value;
};

/** Notes how much of its limit the account has left, where GitLab says it. */
const noteLimit = (
  { account, source }: Who,
  headers: Readonly<Record<string, string>>
) =>
  Effect.gen(function* watchLimit() {
    const left = numberIn(headers["ratelimit-remaining"]);
    const used = numberIn(headers["ratelimit-observed"]);
    const resets = numberIn(headers["ratelimit-reset"]);
    const desk = yield* readsDesk;
    if (left === undefined || used === undefined || resets === undefined) {
      return;
    }
    const until = resets * 1000;
    if (left < (left + used) * LEAVES) {
      desk.low.set(source, {
        failure: new ItemsFailed({
          account,
          code: "rate_limited",
          retry_at: new Date(until).toISOString(),
          said: `Little is left of what GitLab lets ${account} ask, and that is kept for what a person does.`,
          source,
        }),
        until,
      });
    } else {
      desk.low.delete(source);
    }
  });

/**
 * Asks as `who`. `query` writes the question with `part`, which gives a part's text unless this GitLab
 * does not know it. What GitLab failed on within its answer comes back beside it.
 */
export const graph = <A>(
  who: Who,
  query: (part: (one: Part) => string) => string,
  variables: Readonly<Record<string, Schema.Json>>,
  data: Schema.Codec<A, unknown>
) =>
  Effect.gen(function* askGraph() {
    const { missing } = yield* deskOf;
    const unknown = missing.get(who.source) ?? new Set<string>();
    missing.set(who.source, unknown);
    for (let turn = 0; turn < MOST_LEFT_OUT; turn += 1) {
      const used = new Set<string>();
      const text = query(({ text: own, uses }) => {
        if (uses.some((name) => unknown.has(name))) {
          return "";
        }
        for (const name of uses) {
          used.add(name);
        }
        return own;
      });
      const { body, headers } = yield* service.sendWithHeaders({
        account: who.account,
        body: { query: text, variables },
        method: "POST",
        path: "/api/graphql",
        reads: true,
      });
      yield* noteLimit(who, headers);
      const answer = yield* Effect.succeed(body).pipe(
        service.as(
          Schema.Struct({
            data: maybe(data),
            errors: maybe(Schema.Array(Refusal)),
          })
        )
      );
      const errors = answer.errors ?? [];
      if (answer.data !== undefined && answer.data !== null) {
        return { data: answer.data, errors };
      }
      if (errors.some(({ message }) => /\bcomplexity\b/iu.test(message))) {
        return yield* new TooMuch();
      }
      const news = errors
        .filter(({ message }) => UNKNOWN.test(message))
        .flatMap(({ message }) =>
          [...message.matchAll(/'(?<name>\w+)'/gu)].map(([, name = ""]) => name)
        )
        .filter((name) => used.has(name));
      if (news.length === 0) {
        break;
      }
      for (const name of news) {
        unknown.add(name);
      }
    }
    return yield* new UnexpectedAnswer({
      reason: "GitLab refused the question for a page's items",
      service: "GitLab",
    });
  });

/** The number or hash at the end of a global id: `gid://gitlab/DiffNote/1126`. */
export const ownId = (gid: string) => gid.slice(gid.lastIndexOf("/") + 1);
