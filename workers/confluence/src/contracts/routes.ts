// What a person can do in Confluence that its REST API does not offer to this worker. Each has
// its function already, under the name it will keep, so the gap is visible: today it fails with
// NotOffered, naming the route that will offer it (iii's browser worker on Confluence's own page,
// or an API token account). When a route is built, the contract stays and
// only the handler changes.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import {
  account,
  ContentId,
  OfferedFailure,
  site,
  SpaceRef,
} from "./shared.ts";

/** What every refusing function shares: its failures, and a description that says it refuses. */
const refusing = (description: string) => ({
  description: `${description} Not offered yet: fails with NotOffered, which names the route.`,
  error: OfferedFailure,
});

const Done = Schema.Struct({ done: Schema.Boolean });
const File = Schema.Struct({
  base64: Schema.String,
  content_type: Schema.String,
  name: Schema.String,
});
const AccountId = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(128)
).annotate({ description: "An Atlassian account id." });

export const exportPage = defineFunction({
  ...refusing(
    "Exports a page as a PDF or a Word document, as its ••• menu > Export does."
  ),
  id: "confluence::pages::export",
  input: Schema.Struct({
    account,
    format: Schema.Literals(["pdf", "word"]),
    id: ContentId,
    site,
  }),
  output: File,
  readOnly: true,
});

export const exportSpace = defineFunction({
  ...refusing(
    "Exports a whole space as PDF, HTML, CSV or XML (Space settings > Export space)."
  ),
  id: "confluence::spaces::export",
  input: Schema.Struct({
    account,
    format: Schema.Literals(["pdf", "html", "csv", "xml"]),
    site,
    space: SpaceRef,
  }),
  output: File,
  readOnly: true,
});

export const unarchivePage = defineFunction({
  ...refusing(
    "Restores an archived page to the page tree (Space > Archived pages > Restore). Archiving is offered: api-v1::archive-pages."
  ),
  id: "confluence::pages::unarchive",
  input: Schema.Struct({ account, id: ContentId, site }),
  output: Done,
});

export const sharePage = defineFunction({
  ...refusing(
    "Shares a page or blog post with people or teams, with a note, as its Share button does: Confluence tells them by email and in their notifications."
  ),
  id: "confluence::pages::share",
  input: Schema.Struct({
    account,
    id: ContentId,
    note: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2000))),
    people: Schema.Array(AccountId).check(Schema.isMinLength(1)),
    site,
  }),
  output: Done,
});

export const setPublicLink = defineFunction({
  ...refusing(
    "Turns a page's public link on or off, for anyone on the internet to read it (Share > Public link), where the site allows public links."
  ),
  id: "confluence::public-links::set",
  input: Schema.Struct({ account, id: ContentId, on: Schema.Boolean, site }),
  output: Schema.Struct({ url: Schema.NullOr(Schema.String) }),
});

export const setReaction = defineFunction({
  ...refusing(
    "Likes a page, blog post or comment, or adds an emoji reaction to it, or takes either back. Who liked it is read now through the generated likes functions."
  ),
  id: "confluence::reactions::set",
  input: Schema.Struct({
    account,
    id: ContentId.annotate({
      description: "The page's, blog post's or comment's id.",
    }),
    on: Schema.Boolean,
    reaction: Schema.String.check(Schema.isMaxLength(64)).annotate({
      description: "like, or an emoji's short name such as :thumbsup:.",
    }),
    site,
  }),
  output: Done,
});

export const listNotifications = defineFunction({
  ...refusing(
    "Lists the person's Confluence notifications, the bell's list: mentions, comments, shares and edits on what they watch."
  ),
  id: "confluence::notifications::list",
  input: Schema.Struct({
    account,
    site,
    unread: Schema.optionalKey(Schema.Boolean),
  }),
  output: Schema.Struct({
    notifications: Schema.Array(
      Schema.Struct({
        at: Schema.String,
        read: Schema.Boolean,
        text: Schema.String,
        url: Schema.NullOr(Schema.String),
      })
    ),
  }),
  readOnly: true,
});

export const listRecent = defineFunction({
  ...refusing(
    "Lists what the person viewed, edited or was mentioned on lately, as Confluence's Home and Recent lists do."
  ),
  id: "confluence::content::recent",
  input: Schema.Struct({
    account,
    kind: Schema.Literals(["viewed", "worked-on", "starred", "drafts"]),
    site,
  }),
  output: Schema.Struct({
    items: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        title: Schema.String,
        type: Schema.String,
        url: Schema.NullOr(Schema.String),
      })
    ),
  }),
  readOnly: true,
});

export const editWhiteboard = defineFunction({
  ...refusing(
    "Adds to a whiteboard: sticky notes, shapes, text, connectors or cards, described in words. Creating, reading, moving and deleting whiteboards is offered through the generated functions."
  ),
  id: "confluence::whiteboards::edit",
  input: Schema.Struct({
    account,
    change: Schema.String.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(4000)
    ).annotate({
      description:
        "What to add or change, in words, such as three sticky notes for the retro's themes.",
    }),
    id: ContentId.annotate({ description: "The whiteboard's id." }),
    site,
  }),
  output: Done,
});

export const setDatabaseEntry = defineFunction({
  ...refusing(
    "Adds a row to a Confluence database, or changes one's fields. Reading its fields, views and entries is offered through the generated functions."
  ),
  id: "confluence::database-entries::set",
  input: Schema.Struct({
    account,
    database_id: ContentId,
    entry_id: Schema.optionalKey(
      Schema.String.annotate({
        description: "The row to change; a new one without it.",
      })
    ),
    fields: Schema.Record(Schema.String, Schema.String).annotate({
      description: "Field name to value, as the database shows them.",
    }),
    site,
  }),
  output: Schema.Struct({ entry_id: Schema.String }),
});

export const updateFolder = defineFunction({
  ...refusing(
    "Renames a folder in a space's page tree, or moves it under another folder or page."
  ),
  id: "confluence::folders::update",
  input: Schema.Struct({
    account,
    id: ContentId.annotate({ description: "The folder's id." }),
    parent_id: Schema.optionalKey(ContentId),
    site,
    title: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1))),
  }),
  output: Done,
});

export const spaceAnalytics = defineFunction({
  ...refusing(
    "Reads a space's analytics: views and readers over time, and its most read pages (Space > Analytics). One page's views and viewers are offered now: api-v1::get-views, api-v1::get-viewers."
  ),
  id: "confluence::analytics::space",
  input: Schema.Struct({
    account,
    period: Schema.Literals(["week", "month", "quarter", "year"]),
    site,
    space: SpaceRef,
  }),
  output: Schema.Struct({
    pages: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        title: Schema.String,
        views: Schema.Int,
      })
    ),
    readers: Schema.Int,
    views: Schema.Int,
  }),
  readOnly: true,
});

export const setPersonalSettings = defineFunction({
  ...refusing(
    "Changes the person's own Confluence settings: email notifications and their frequency, language, time zone, editor and keyboard shortcuts (Profile > Settings)."
  ),
  id: "confluence::settings::set",
  input: Schema.Struct({
    account,
    setting: Schema.Literals([
      "email-notifications",
      "email-frequency",
      "language",
      "time-zone",
      "editor",
      "keyboard-shortcuts",
    ]),
    site,
    value: Schema.String.check(Schema.isMaxLength(200)),
  }),
  output: Done,
});

export const getUserEmails = defineFunction({
  ...refusing(
    "Answers the email addresses of Atlassian accounts, where their privacy settings let the person see them."
  ),
  id: "confluence::users::emails",
  input: Schema.Struct({
    account,
    account_ids: Schema.Array(AccountId).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(100)
    ),
    site,
  }),
  output: Schema.Struct({
    emails: Schema.Array(
      Schema.Struct({ account_id: Schema.String, email: Schema.String })
    ),
  }),
  readOnly: true,
});

export const getAdminKey = defineFunction({
  ...refusing(
    "Says whether the person holds an admin key, which lets a site admin see restricted content, and until when."
  ),
  id: "confluence::admin-key::get",
  input: Schema.Struct({ account, site }),
  output: Schema.Struct({ expires: Schema.NullOr(Schema.String) }),
  readOnly: true,
});

export const setAdminKey = defineFunction({
  ...refusing(
    "Takes an admin key for some minutes, or gives it up. Only a site or organization admin can hold one."
  ),
  id: "confluence::admin-key::set",
  input: Schema.Struct({
    account,
    minutes: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ maximum: 1440, minimum: 1 }))
    ),
    on: Schema.Boolean,
    site,
  }),
  output: Schema.Struct({ expires: Schema.NullOr(Schema.String) }),
});
