// One question to SBB as the account: a fixed document (queries.ts) sent by web-sessions from the
// site's own page, which adds the person's token to it. This worker never sees the token. The wide
// event gets the question's name and the status, never what SBB answered.
import { Effect, Schema, SchemaIssue } from "effect";
import { EvlogLogger } from "iii-effect";

import { SbbRefused, UnexpectedAnswer } from "./contracts/errors.ts";
import { QUERIES } from "./queries.ts";
import { API, site } from "./service.ts";
import { settings } from "./settings.ts";

/** An id SBB gave, to be sent back to it: nothing web-sessions blanked can pass for one. */
export const Id = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][\w.:=+/-]*$/u)
);

/** The fields that did not fit, by name alone: never SBB's own words, which are the person's data. */
const misfits = SchemaIssue.makeFormatterStandardSchemaV1();
/** Which entry of a list it was says nothing, and would name each of them. */
const ENTRY = /^\d+$/u;
const placesOf = (issue: SchemaIssue.Issue) => [
  ...new Set(
    misfits(issue).issues.map(({ path }) =>
      (path ?? [])
        .map(String)
        .map((key) => (ENTRY.test(key) ? "*" : key))
        .join(".")
    )
  ),
];

/** A GraphQL failure comes with status 200, beside whatever could be answered. */
const isRefusal = Schema.is(Schema.Struct({ errors: Schema.Unknown }));

const isAnswer = Schema.is(Schema.Struct({ data: Schema.Unknown }));

/** Asks SBB `name` as the account, and decodes what it answers under `data`. */
export const ask = <
  S extends Schema.Top & { readonly DecodingServices: never },
>(
  name: keyof typeof QUERIES,
  schema: S,
  account: string | undefined,
  variables: Schema.JsonObject = {}
) =>
  Effect.gen(function* asking() {
    const log = yield* EvlogLogger;
    const question = {
      body: { query: QUERIES[name], variables },
      method: "POST",
      origin: API,
      path: "/",
    } as const;
    const { body, status } = yield* site.json(
      account === undefined ? question : { ...question, account }
    );
    log.set({ sbb: { asked: { [name]: status } } });
    if (status < 200 || status >= 300 || isRefusal(body)) {
      return yield* new SbbRefused({ asked: name, status });
    }
    return yield* Schema.decodeUnknownEffect(schema)(
      isAnswer(body) ? body.data : undefined,
      { errors: "all" }
    ).pipe(
      Effect.mapError(
        ({ issue }) =>
          new UnexpectedAnswer({
            asked: name,
            at: placesOf(issue).slice(0, 10),
          })
      )
    );
  });

/** The language SBB's names come in, as its API spells it. */
export const language = settings.get.pipe(
  Effect.map((s) => s.language.toUpperCase())
);
