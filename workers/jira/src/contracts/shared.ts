/* oxlint-disable max-classes-per-file, no-redeclare -- the failures the worker's own functions share; a schema and its type share a name. */
// What every contract of the worker shares: the account and site fields, the failures, and the
// shapes of keys, pages and text. contracts.ts and the modules beside this one build on it.
import { GAP, SiteNotFound } from "atlassian";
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

/** A comment's text was not changed: it could not be read first. */
export class CommentNotChanged extends Schema.TaggedError<CommentNotChanged>()(
  "CommentNotChanged",
  { reason: Schema.String }
) {
  override get message() {
    return this.reason;
  }
}

/** A comment was not added: the call does not say who reads it, or says it where nobody can choose. */
export class CommentNotAdded extends Schema.TaggedError<CommentNotAdded>()(
  "CommentNotAdded",
  { reason: Schema.String }
) {
  override get message() {
    return `Nothing was added: ${this.reason}.`;
  }
}

/** A comment is there that was to be an internal note, and Jira does not say that it is one. */
export class CommentMayBePublic extends Schema.TaggedError<CommentMayBePublic>()(
  "CommentMayBePublic",
  { id: Schema.String.annotate({ description: "The comment's id." }) }
) {
  override get message() {
    return `half_done: The comment ${this.id} is on the request, but Jira does not say that it is an internal note, so the customer may read it. Look at it in Jira now, and delete it there if they must not.`;
  }
}

/** An issue was not changed: it could not be read first. */
export class IssueNotChanged extends Schema.TaggedError<IssueNotChanged>()(
  "IssueNotChanged",
  { reason: Schema.String }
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
      'More fields to set, by id, in Jira\'s REST shape: {"customfield_10020": 3}. jira::create-fields::list says which there are and what they take. On an issue that is there a list takes the place of the one it has, and null empties a field.',
  })
);
/** The longest text a call takes. */
export const MOST_CHARACTERS = 32_000;
/** Text written to Jira as rich text: paragraphs, and mentions in Jira's own markup. */
export const text = (description: string) =>
  Schema.String.check(Schema.isMaxLength(MOST_CHARACTERS)).annotate({
    description: `${description} [~accountid:<account id>] mentions a person (jira::users::search gives the id).`,
  });

/** What a text can hold beside its words, as names.dropped, a failure and an answer name it. */
export const Formatting = Schema.Literals([
  "code blocks",
  "dates",
  "dividers",
  "emoji",
  "headings",
  "inline code",
  "links",
  "lists",
  "mentions",
  "nested lists",
  "numbered lists",
  "panels",
  "quotes",
  "raised or lowered text",
  "status labels",
  "struck-out text",
  "tables",
  "text styles",
]);
export type Formatting = typeof Formatting.Type;

const READS = {
  description: 'jira::issues::get with fields ["description"], under extra',
  text: "jira::api::get-comment",
};

/** A new text would have lost formatting that is there and says something. Nothing was changed. */
export class WouldLoseFormatting extends Schema.TaggedError<WouldLoseFormatting>()(
  "WouldLoseFormatting",
  {
    lost: Schema.Array(Schema.String).annotate({
      description:
        "What would go and the call does not say, as names.dropped takes it: description: tables.",
    }),
    what: Schema.Literals(["description", "text"]).annotate({
      description: "An issue's description, or a comment's text.",
    }),
  }
) {
  override get message() {
    const has = (kind: Formatting) =>
      this.lost.includes(`${this.what}: ${kind}`);
    return [
      `Nothing was changed: the new text would lose formatting that stands there (${this.lost.join(", ")}).`,
      `To keep it, read the document (${READS[this.what]}), change only the words in it and send it whole as ${this.what}_adf.`,
      has("mentions")
        ? "A mention stays one written as [~accountid:<account id>], and is then left out of names.dropped."
        : "",
      has("numbered lists")
        ? "Lines keep their numbers written as 1. and so on; a list that begins at another number stays only in the document."
        : "",
      has("struck-out text") || has("raised or lowered text")
        ? "Struck-out, raised or lowered words are gone too when most of them are others, or stand without it now."
        : "",
      `Or ask the person, and say what goes in names.dropped, beside what it says already: ${JSON.stringify(this.lost)}.`,
    ]
      .filter((sentence) => sentence !== "")
      .join(" ");
  }
}

/** Parts as names.kept takes them. */
const saidParts = (parts: readonly string[]) =>
  parts.length === 0 ? "none" : JSON.stringify(parts);
/** A new text has other parts no line can show than the one it was to replace. Nothing was changed. */
export class PartsNotKept extends Schema.TaggedError<PartsNotKept>()(
  "PartsNotKept",
  {
    given: Schema.Array(Schema.String).annotate({
      description: "Those the call has, such as 1 picture or file.",
    }),
    there: Schema.Array(Schema.String).annotate({
      description: "Those that stand there now.",
    }),
    what: Schema.Literals(["description", "text"]).annotate({
      description: "An issue's description, or a comment's text.",
    }),
  }
) {
  override get message() {
    return `Nothing was changed: what no line can show the person has to stay exactly as it stands there, and it does not (there now: ${saidParts(this.there)}; in the call: ${saidParts(this.given)}).${saidParts(this.there) === saidParts(this.given) ? " The difference is inside one of them, or their order." : ""} Read the document (${READS[this.what]}), change only the words around such parts and send it whole as ${this.what}_adf, with names.kept: each the same node with the same attributes, none left out, added or repeated, in the same order. ${GAP} in a text only stands for such a part where it is read. To add, remove or change one, or to move one past another, the person does it in Jira.`;
  }
}

/** Somebody changed what the caller had read. Nothing was changed by this call. */
export class ChangedSince extends Schema.TaggedError<ChangedSince>()(
  "ChangedSince",
  {
    updated: Schema.NullOr(Schema.String).annotate({
      description: "When it last changed, as Jira gives it.",
    }),
  }
) {
  override get message() {
    return `The issue was not changed: somebody changed it since it was read (${this.updated ?? "Jira does not say when"}). Read it again and decide on what it says now.`;
  }
}

/** Atlassian Document Format, Jira's own form of a text. */
export const adf = (description: string) =>
  Schema.optionalKey(
    Schema.Struct({
      content: Schema.Array(Schema.Json),
      type: Schema.Literal("doc"),
      version: Schema.Literal(1),
    }).annotate({ description })
  );
/** What went with a plain text, for the answer of a call that replaced one. */
export const lost = Schema.optionalKey(
  Schema.Array(Schema.String).annotate({
    description:
      "The formatting the text before held and that is gone with this call, such as description: text styles; absent when there was none.",
  })
);

/** What a text that is read as words shows of the rest, for whoever reads it. */
export const READ_AS_WORDS = `${GAP} stands for something without words there, such as a picture, and ~~words~~ are struck out: never write a text back with these in it.`;

/** A person as the worker answers one. */
export const Person = Schema.Struct({
  account_id: Schema.String,
  name: Schema.String,
});
