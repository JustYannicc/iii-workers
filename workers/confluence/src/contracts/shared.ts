/* oxlint-disable max-classes-per-file -- the worker's failures, together. */
// What every contract shares: the account and site fields, the failures, ids, paging and bodies.
import { SiteNotFound } from "atlassian";
import { Schema } from "effect";

import { service } from "../service.ts";

export { siteField as site } from "atlassian";

export const { account } = service;

/** No space with that key is visible to the account. */
export class SpaceNotFound extends Schema.TaggedError<SpaceNotFound>()(
  "SpaceNotFound",
  { space: Schema.String }
) {
  override get message() {
    return `No Confluence space ${this.space} is visible to this account. confluence::spaces::list shows the ones that are.`;
  }
}

/** The call's input asks for something contradictory or empty; nothing was sent. */
export class InputRefused extends Schema.TaggedError<InputRefused>()(
  "InputRefused",
  { reason: Schema.String }
) {
  override get message() {
    return this.reason;
  }
}

/** Plain text would drop what the body has beside paragraphs; nothing was changed. */
export class WouldLoseFormatting extends Schema.TaggedError<WouldLoseFormatting>()(
  "WouldLoseFormatting",
  {
    lost: Schema.Array(Schema.String).annotate({
      description:
        "How many of each kind plain text cannot hold, such as 3 tables, 4 mentions.",
    }),
  }
) {
  override get message() {
    return `Nothing was changed: ${cannotHold(this.lost)}`;
  }
}
/** What plain text would drop, and the way that keeps it. */
export const cannotHold = (lost: readonly string[]) =>
  `plain text would drop ${lost.join(", ")}. Read the body, change its storage and send that as storage.`;

/** Not offered yet: what it is, why, and the route that will offer it. Nothing was sent. */
export class NotOffered extends Schema.TaggedError<NotOffered>()("NotOffered", {
  capability: Schema.String,
  reason: Schema.String,
  route: Schema.String,
}) {
  override get message() {
    return `${this.capability}: ${this.reason} Route: ${this.route}`;
  }
}

/** What any Confluence function can fail with. AccountNotFound and SignInRequired need a person. */
export const Failure = Schema.Union([
  service.Failure,
  SiteNotFound,
  SpaceNotFound,
  InputRefused,
]);

/** What a function that may not be offered yet can fail with: Failure, or NotOffered. */
export const OfferedFailure = Schema.Union([Failure, NotOffered]);

export const ContentId = Schema.String.check(
  Schema.isPattern(/^[0-9]{1,20}$/u)
).annotate({ description: "The page's id, the number in its address." });

export const SpaceRef = Schema.String.check(
  Schema.isPattern(/^~?[A-Za-z0-9_-]{1,255}$/u)
).annotate({
  description:
    "The space's key, such as ENG (a personal space's starts with ~), or its numeric id.",
});

export const limit = Schema.optionalKey(
  Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 })).annotate({
    description:
      "Most to answer; the worker's page_size setting (25) unless given.",
  })
);
export const cursor = Schema.optionalKey(
  Schema.String.check(Schema.isMaxLength(2000)).annotate({
    description: "Pass next_cursor from the last answer to read on.",
  })
);
export const NextCursor = Schema.NullOr(Schema.String).annotate({
  description: "Pass as cursor to read the next page; null on the last.",
});
export const Url = Schema.NullOr(
  Schema.String.annotate({ description: "Where a person opens it." })
);

/** A body given as storage format or as text, never both. */
export const bodyInput = {
  storage: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(500_000)).annotate({
      description:
        "The body in Confluence's storage format (XHTML with ac: macros), for formatting, tables and links. Give this or text.",
    })
  ),
  text: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(200_000)).annotate({
      description:
        "The body as plain text; blank lines part paragraphs. Give this or storage. It holds paragraphs only, so it does not replace a body with anything else in it, such as a table, a mention or an inline comment: change that body's storage.",
    })
  ),
};

/** What a text has beside paragraphs, as reading it answers. */
export const Formatting = Schema.NullOr(Schema.Array(Schema.String)).annotate({
  description:
    "What the body has beside plain paragraphs: how many of a kind (3 tables, 4 mentions), each picture and attached file by name (picture plan.png) and each inline comment by the words it is on (comment 1f2e on the roof). Unless it is empty, change the body as storage: plain text would drop it, and is refused. Pass it as names.formatting when changing the body; null when the body cannot be read that way, and then only a person can change it, in Confluence.",
});

/** Which way a page's or post's body is answered: both hold the same words, so one is enough to read. */
export const body = Schema.optionalKey(
  Schema.Literals(["text", "storage"]).annotate({
    description:
      "Answer the body this way alone: text to read it, storage to change it. Left out, it comes both ways, which is more than twice as long.",
  })
);

/** The body of a page or blog post, read both ways, or the one way asked for. */
export const bodyOutput = {
  formatting: Formatting,
  holds: Schema.NullOr(Schema.Array(Schema.String)).annotate({
    description:
      "The macros, elements and hidden words of the body that the line a person approves cannot show. Pass it as names.holds when changing the body; null when the body cannot be read that way.",
  }),
  storage: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The body in Confluence's storage format, as kept: write it back changed to keep its formatting. Absent when only text was asked for.",
    })
  ),
  text: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The body as plain text, for reading. Absent when only storage was asked for.",
    })
  ),
};

export const Title = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(255)
);

export const message = Schema.optionalKey(
  Schema.String.check(Schema.isMaxLength(500)).annotate({
    description: "What changed, shown in the history.",
  })
);

export const version = Schema.optionalKey(
  Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
    description:
      "The version the change was made against, as last read. Without it the current one is read first.",
  })
);
