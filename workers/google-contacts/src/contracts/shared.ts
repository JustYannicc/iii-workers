/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What every Contacts contract shares: the account field and failures, the names Google gives
// people and groups, the shape of a person, and the fields a write may set.
import { Schema } from "effect";

import { service } from "../service.ts";

export { ServiceRefused, UnexpectedAnswer } from "signalbox-connect/service";

/** What any Contacts function can fail with. The first two say what a person has to do. */
export const { Failure } = service;
export const { account } = service;

/** A saved contact's resource name, as Google gives it: people/c and an id. */
export const ContactName = Schema.String.check(
  Schema.isPattern(/^people\/c[A-Za-z0-9_-]+$/u)
).annotate({
  description:
    "A saved contact's resource_name, such as people/c4210896753102938472.",
});

/** A saved contact, or a person of a Workspace directory (people/ and digits). */
export const PersonName = Schema.String.check(
  Schema.isPattern(/^people\/(?:c[A-Za-z0-9_-]+|[0-9]+)$/u)
).annotate({
  description:
    "A saved contact's resource_name (people/c…) or a Workspace directory person's (people/ and digits). A people/ and digits name is always read through the directory, which needs Google Contacts directory turned on for the account.",
});

/** An other contact's resource name: otherContacts/c and an id. */
export const OtherContactName = Schema.String.check(
  Schema.isPattern(/^otherContacts\/c[A-Za-z0-9_-]+$/u)
).annotate({
  description: "An other contact's resource_name, such as otherContacts/c42.",
});

/** A contact group's resource name, such as contactGroups/myContacts or contactGroups/3a1b. */
export const GroupName = Schema.String.check(
  Schema.isPattern(/^contactGroups\/[A-Za-z0-9_-]+$/u)
).annotate({
  description:
    "A contact group's resource_name, such as contactGroups/myContacts or contactGroups/starred.",
});

export const NextPage = Schema.NullOr(Schema.String).annotate({
  description:
    "Pass as page_token, with the same other inputs, to read the next page; null on the last page.",
});

export const Total = Schema.NullOr(Schema.Int).annotate({
  description: "How many there are in all, when Google says.",
});

/**
 * The contact changed after the caller read it: the etag it passed is not the contact's or the
 * group's any more. Nothing was written.
 */
export class Changed extends Schema.TaggedError<Changed>()("Changed", {
  resource_name: Schema.String,
}) {
  override get message() {
    return `${this.resource_name} changed since it was read; read it again and pass its new etag.`;
  }
}
