// What every function shares: the account and site fields, the failures, and the shapes of ids,
// pages and text that more than one contract takes.
import { SiteNotFound } from "atlassian";
import { Schema } from "effect";

import { service } from "../service.ts";

export { ServiceRefused, UnexpectedAnswer } from "connect/service";
export { SiteNotFound, siteField as site } from "atlassian";

export const { account } = service;

/** What any Service Management function can fail with. The first two need a person. */
export const Failure = Schema.Union([service.Failure, SiteNotFound]);

export const RequestKey = Schema.String.check(
  Schema.isPattern(/^(?:[A-Za-z][A-Za-z0-9_]*-[0-9]+|[0-9]+)$/u)
).annotate({ description: "The request's key, such as HELP-12, or its id." });
export const NumericId = Schema.String.check(
  Schema.isPattern(/^[0-9]{1,20}$/u)
);

export const limit = Schema.optionalKey(
  Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 })).annotate({
    description:
      "Most to answer; the worker's page_size setting (25) unless given.",
  })
);
export const start = Schema.optionalKey(
  Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
    description: "Pass next_start from the last answer to read on.",
  })
);
export const NextStart = Schema.NullOr(Schema.Int).annotate({
  description: "Pass as start to read the next page; null on the last.",
});
export const text = (description: string) =>
  Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(32_000)
  ).annotate({ description });

/**
 * Not offered to this worker yet: the API lacks it, the service does not ask for the scope it
 * needs, or it needs another route. The route planned for it is named.
 */
export class NotOffered extends Schema.TaggedError<NotOffered>()("NotOffered", {
  capability: Schema.String,
  reason: Schema.String,
  route: Schema.String,
}) {
  override get message() {
    return `${this.capability}: ${this.reason} Planned route: ${this.route}`;
  }
}
