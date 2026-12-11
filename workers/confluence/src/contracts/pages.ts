/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Sites, search, spaces and pages: the contracts. Pages read back as text and as storage format.
import { Site } from "atlassian";
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import {
  account,
  bodyInput,
  bodyOutput,
  ContentId,
  cursor,
  Failure,
  limit,
  NextCursor,
  site,
  SpaceRef,
  Title,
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
  description:
    "Lists the Confluence sites an Atlassian account reaches, with the name, address and cloud id a call can pass as site.",
  error: Failure,
  id: "confluence::sites::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ sites: Schema.Array(Site) }),
  readOnly: true,
});

export const searchContent = defineFunction({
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
  description:
    "Reads one Confluence page: its title, space, version, and its body as text and in storage format.",
  error: Failure,
  id: "confluence::pages::get",
  input: Schema.Struct({ account, id: ContentId, site }),
  output: Page,
  readOnly: true,
});

export const createPage = defineFunction({
  description:
    "Creates a Confluence page in a space, under a parent page or at the top of the space's page tree, from text or storage format.",
  error: Failure,
  id: "confluence::pages::create",
  input: Schema.Struct({
    account,
    ...bodyInput,
    parent_id: Schema.optionalKey(ContentId),
    site,
    space: SpaceRef,
    title: Title,
  }),
  output: PageSummary,
});

export const updatePage = defineFunction({
  description:
    "Replaces a Confluence page's title or body, as a new version. Without version, the page's current one is read first; with it, a page changed since fails with 409.",
  error: Failure,
  id: "confluence::pages::update",
  input: Schema.Struct({
    account,
    ...bodyInput,
    id: ContentId,
    message: Schema.optionalKey(
      Schema.String.check(Schema.isMaxLength(500)).annotate({
        description: "What changed, shown in the page's history.",
      })
    ),
    site,
    title: Schema.optionalKey(Title),
    version: Schema.optionalKey(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
        description:
          "The version the change was made against, from confluence::pages::get.",
      })
    ),
  }),
  output: PageSummary,
});

export const deletePage = defineFunction({
  description:
    "Moves a Confluence page to the space's trash, where a space admin can restore it.",
  error: Failure,
  id: "confluence::pages::delete",
  input: Schema.Struct({ account, id: ContentId, site }),
  output: Schema.Struct({ id: Schema.String }),
});
