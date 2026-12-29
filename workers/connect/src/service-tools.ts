/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What a service's description says of its tools (`api.tools`): the MCP server connect calls them at
// for the service's own worker, and what that server's refusals and its day mean. Everything a
// service has of its own is said here, so connect's code names none. No table and no Node: a
// description is read in a page too.
import * as Schema from "effect/Schema";

/** The most tools a description may name. */
const MOST_NAMED = 100;
/** The most permissions a description may ask for its tools. */
const MOST_SCOPES = 20;

const Codes = Schema.Array(
  Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_.:-]{1,64}$/u))
);

/** How a failed call says who or what refused it: by a code, else by a sentence, word for word. */
const Says = Schema.Struct({
  codes: Codes.annotate({
    description: "Codes that say so, each one of errors.codes.",
  }),
  texts: Schema.optionalKey(
    Schema.Array(Schema.NonEmptyString.check(Schema.isMaxLength(500))).annotate(
      {
        description:
          "For a server that may leave its code out: the whole sentence it answers in English, compared exactly and never passed on.",
      }
    )
  ),
});

export const ToolErrors = Schema.Struct({
  administrator: Schema.optionalKey(Says),
  at: Schema.Array(Schema.String)
    .check(Schema.isMinLength(1), Schema.isMaxLength(8))
    .annotate({
      description:
        "Where the result of a call that failed holds the server's machine code: JSON pointers into the result, tried in order, the first holding a declared code winning.",
    }),
  codes: Codes.annotate({
    description:
      "The codes a worker may branch on. Any other is passed on as other.",
  }),
  limit: Schema.optionalKey(Says),
  person: Schema.optionalKey(Says),
  status_at: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "A JSON pointer into the result to the HTTP status the failure stands for. A 4xx there says the call was refused; without one connect cannot say that nothing happened.",
    })
  ),
});
export type ToolErrors = typeof ToolErrors.Type;

export const ToolDay = Schema.Struct({
  counts: Schema.optionalKey(
    Schema.Record(
      Schema.String,
      Schema.Int.check(Schema.isGreaterThan(0))
    ).annotate({
      description:
        "Tools whose one call the service counts as several, with how many. Any other counts as one.",
    })
  ),
  most: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThan(0)).annotate({
      description:
        "How many calls the service takes a day, from all accounts together. Connect sends none past it.",
    })
  ),
  time_zone: Schema.NonEmptyString.annotate({
    description:
      "The time zone the service's day starts in, such as America/Los_Angeles.",
  }),
});
export type ToolDay = typeof ToolDay.Type;

export const ServiceTools = Schema.Struct({
  day: Schema.optionalKey(ToolDay),
  errors: Schema.optionalKey(ToolErrors),
  names: Schema.Array(
    Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_.-]{1,128}$/u))
  )
    .check(Schema.isMinLength(1), Schema.isMaxLength(MOST_NAMED))
    .annotate({
      description:
        "The tools the service's worker calls. Connect refuses any other before anything is sent.",
    }),
  scopes: Schema.optionalKey(
    Schema.Array(Schema.NonEmptyString)
      .check(Schema.isMinLength(1), Schema.isMaxLength(MOST_SCOPES))
      .annotate({
        description:
          "What a sign-in for agents asks for to call these tools, as the service lists it for its MCP server. Which tools such a sign-in covers, with which of these, is written in connect (apart.ts); a description that says scopes for one of them is taken from that product's own worker alone.",
      })
  ),
  url: Schema.String.annotate({
    description:
      "The service's MCP server (stateless, protocol 2026-07-28): one HTTPS address, or plain HTTP on this machine, as base_url may be. The sign-in for tools is sent to no other. No redirect from it is followed.",
  }),
}).annotate({
  description:
    "For a service whose worker calls the tools of the service's own MCP server through connect::call-tool.",
});
export type ServiceTools = typeof ServiceTools.Type;
