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
      description: "Cost per tool call. Defaults to one.",
    })
  ),
  most: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThan(0)).annotate({
      description: "Daily call limit across all accounts.",
    })
  ),
  time_zone: Schema.NonEmptyString.annotate({
    description: "Time zone for the daily limit, such as America/Los_Angeles.",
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
      description: "Names of the tools this worker uses.",
    }),
  questions: Schema.optionalKey(
    Schema.Struct({
      allows: Schema.optionalKey(
        Codes.annotate({
          description: "Choices that allow this call once.",
        })
      ),
      refuses: Codes.annotate({
        description: "Choices that stop this call.",
      }),
    }).annotate({
      description: "A question with one choice before the tool runs.",
    })
  ),
  scopes: Schema.optionalKey(
    Schema.Array(Schema.NonEmptyString)
      .check(Schema.isMinLength(1), Schema.isMaxLength(MOST_SCOPES))
      .annotate({
        description:
          "Permissions the service lists for an agent sign-in to its MCP tools.",
      })
  ),
  url: Schema.String.annotate({
    description:
      "Stateless MCP 2026-07-28 endpoint. HTTPS or local HTTP only. Connect sends the sign-in here and follows no redirects.",
  }),
}).annotate({
  description: "The service's own MCP tools for connect::call-tool.",
});
export type ServiceTools = typeof ServiceTools.Type;
