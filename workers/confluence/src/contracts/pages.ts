/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Sites, search, spaces and pages: the contracts. Pages read back as text and as storage format.
import { Site } from "atlassian";
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import {
  account,
  body,
  bodyOutput,
  ContentId,
  cursor,
  Failure,
  limit,
  NextCursor,
  site,
  SpaceRef,
  Url,
} from "./shared.ts";

export const Space = Schema.Struct({
  id: Schema.String,
  key: Schema.String,
  name: Schema.String,
  type: Schema.NullOr(Schema.String),
  url: Url,
});

/** A page as a list shows it. */
export const PageSummary = Schema.Struct({
  id: Schema.String,
  parent_id: Schema.NullOr(Schema.String),
  space_id: Schema.String,
  status: Schema.String,
  title: Schema.String,
  url: Url,
  version: Schema.NullOr(Schema.Int),
});
export type PageSummary = typeof PageSummary.Type;

/** A page read on its own: the summary, who changed it last and what it says. */
export const Page = Schema.Struct({
  ...PageSummary.fields,
  author_id: Schema.NullOr(Schema.String),
  ...bodyOutput,
  updated: Schema.NullOr(Schema.String),
});
export type Page = typeof Page.Type;

export const listSites = defineFunction({
  title: "List sites",
  description:
    "Lists the Confluence sites an Atlassian account reaches, with the name, address and cloud id a call can pass as site.",
  error: Failure,
  id: "confluence::sites::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ sites: Schema.Array(Site) }),
  readOnly: true,
});

export const searchContent = defineFunction({
  title: "Search pages and posts",
  description:
    'Finds Confluence pages, blog posts and other content by CQL, such as text ~ "release plan" AND type = page ORDER BY lastmodified DESC. Answers titles, spaces, an excerpt and where each is; read a page with confluence::pages::get.',
  error: Failure,
  id: "confluence::content::search",
  input: Schema.Struct({
    account,
    cql: Schema.String.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(10_000)
    ).annotate({ description: "A CQL query." }),
    cursor,
    limit,
    site,
  }),
  output: Schema.Struct({
    next_cursor: NextCursor,
    results: Schema.Array(
      Schema.Struct({
        excerpt: Schema.String,
        id: Schema.NullOr(Schema.String),
        last_modified: Schema.NullOr(Schema.String),
        space: Schema.NullOr(Schema.String),
        title: Schema.String,
        type: Schema.NullOr(Schema.String),
        url: Url,
      })
    ),
  }),
  readOnly: true,
});

export const listSpaces = defineFunction({
  title: "List spaces",
  description:
    "Lists the Confluence spaces the account can see, optionally only those with the given keys.",
  error: Failure,
  id: "confluence::spaces::list",
  input: Schema.Struct({
    account,
    cursor,
    keys: Schema.optionalKey(
      Schema.Array(SpaceRef).annotate({
        description: "Only these spaces, by key or numeric id.",
      })
    ),
    limit,
    site,
  }),
  output: Schema.Struct({
    next_cursor: NextCursor,
    spaces: Schema.Array(Space),
  }),
  readOnly: true,
});

export const listPages = defineFunction({
  title: "List pages",
  description:
    "Lists the current pages of a Confluence space (not archived or trashed ones), or the one with an exact title in it.",
  error: Failure,
  id: "confluence::pages::list",
  input: Schema.Struct({
    account,
    cursor,
    limit,
    site,
    space: SpaceRef,
    title: Schema.optionalKey(
      Schema.String.annotate({ description: "Only the page with this title." })
    ),
  }),
  output: Schema.Struct({
    next_cursor: NextCursor,
    pages: Schema.Array(PageSummary),
  }),
  readOnly: true,
});

export const getPage = defineFunction({
  title: "Read a page",
  description:
    "Reads one Confluence page: its title, space, status, version, and its body as text and in storage format, or one of the two. Without a published one, it answers the draft (status draft), else the one archived or in the trash.",
  error: Failure,
  id: "confluence::pages::get",
  input: Schema.Struct({ account, body, id: ContentId, site }),
  output: Page,
  readOnly: true,
});
