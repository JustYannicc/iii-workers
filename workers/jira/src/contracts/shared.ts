/* oxlint-disable max-classes-per-file -- the failures the worker's own functions share. */
// What every contract of the worker shares: the account and site fields, the failures, and the
// shapes of keys, pages and text. contracts.ts and the modules beside this one build on it.
import { SiteNotFound } from "atlassian";
import { Schema } from "effect";

import { service } from "../service.ts";

export { siteField as site } from "atlassian";

export const { account } = service;

/** A transition, issue type or other choice named by the call that the issue does not offer. */
export class ChoiceNotFound extends Schema.TaggedError<ChoiceNotFound>()(
  "ChoiceNotFound",
  {
    available: Schema.Array(Schema.String),
    given: Schema.String,
    what: Schema.String,
  }
) {
  override get message() {
    return `There is no ${this.what} called ${this.given}. There is: ${this.available.join(", ") || "none"}.`;
  }
}

/** A comment's text was not changed: who sees it is not as the call says, or could not be read. */
export class CommentNotChanged extends Schema.TaggedError<CommentNotChanged>()(
  "CommentNotChanged",
  {
    reason: Schema.String,
    visible_to: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Who alone can see the comment: what to pass as visible_to to change its text.",
      })
    ),
  }
) {
  override get message() {
    return this.reason;
  }
}

/** What any Jira function can fail with. AccountNotFound and SignInRequired need a person. */
export const Failure = Schema.Union([
  service.Failure,
  SiteNotFound,
  ChoiceNotFound,
]);

export const IssueKey = Schema.String.check(
  Schema.isPattern(/^(?:[A-Za-z][A-Za-z0-9_]*-[0-9]+|[0-9]+)$/u)
).annotate({ description: "The issue's key, such as PROJ-12, or its id." });
export const ProjectKey = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_]{1,64}$/u)
).annotate({ description: "The project's key, such as PROJ, or its id." });
export const NumericId = Schema.String.check(
  Schema.isPattern(/^[0-9]{1,20}$/u)
);
export const FieldId = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_.:-]{1,100}$/u)
);

export const limit = Schema.optionalKey(
  Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 })).annotate({
    description:
      "Most to answer; the worker's page_size setting (25) unless given.",
  })
);
export const startAt = Schema.optionalKey(
  Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
    description: "Pass next_start_at from the last answer to read on.",
  })
);
export const NextStart = Schema.NullOr(Schema.Int).annotate({
  description: "Pass as start_at to read the next page; null on the last.",
});

export const Extra = Schema.Record(Schema.String, Schema.Json);
export const fieldsWanted = Schema.optionalKey(
  Schema.Array(FieldId).annotate({
    description:
      "More fields to read, by id (customfield_10020) or name as Jira's REST API knows it; answered under extra, as Jira gives them.",
  })
);
export const fieldsToSet = Schema.optionalKey(
  Extra.annotate({
    description:
      'More fields to set, by id, in Jira\'s REST shape: {"customfield_10020": 3}. jira::create-fields::list says which there are and what they take.',
  })
);
/** Text written to Jira as rich text: paragraphs, and mentions in Jira's own markup. */
export const text = (description: string) =>
  Schema.String.check(Schema.isMaxLength(32_000)).annotate({
    description: `${description} [~accountid:<account id>] mentions a person (jira::users::search gives the id).`,
  });

/** A person as the worker answers one. */
export const Person = Schema.Struct({
  account_id: Schema.String,
  name: Schema.String,
});
