/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What a connected Atlassian account reports by itself: a Confluence page or blog post it can see got
// a new version. Ids and Confluence's own times only: no title, text, address, space name or person.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { accountRemoved } from "removed-accounts/contract";

const NumericId = Schema.String.check(Schema.isPattern(/^[0-9]{1,20}$/u));

/** What both events carry beside the id of the thing itself. */
const shared = {
  account: Schema.String.annotate({
    description: "The connected Atlassian account that sees it.",
  }),
  at: Schema.String.annotate({
    description:
      "When Confluence stored the version it has now (RFC 3339, UTC).",
  }),
  by_account: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "Whether this account wrote the version it has now. Says nothing of other versions since the last check, and is left out where Confluence does not say who did.",
    })
  ),
  event_id: Schema.String.annotate({
    description:
      "The same for the same change: one can come twice, so act once per event_id. The account, the site, the page or blog post and Confluence's time of the change.",
  }),
  kind: Schema.Literals(["created", "changed"]).annotate({
    description:
      "created: published since the last check, also when it was changed again meanwhile. changed: any other new version, such as an edited text or title, and a draft begun before the last check that was published and changed again since.",
  }),
  site: Schema.String.annotate({
    description:
      "The cloud id of its Confluence site, for the site argument of the worker's functions.",
  }),
  space_id: Schema.optionalKey(
    NumericId.annotate({
      description:
        "The numeric id of the space it is in, which the worker's functions take as space too.",
    })
  ),
  version: Schema.Int.annotate({
    description:
      "The number of the version it has now. Confluence numbers the versions anew when somebody deletes one, so never tell changes apart by it.",
  }),
};

/** `confluence::on-page-changed`: one page, a live doc included. */
export const PageChanged = Schema.Struct({
  ...shared,
  page_id: NumericId.annotate({ description: "The page's id." }),
});
export type PageChanged = typeof PageChanged.Type;

/** `confluence::on-blogpost-changed`: one blog post. */
export const BlogPostChanged = Schema.Struct({
  ...shared,
  blogpost_id: NumericId.annotate({ description: "The blog post's id." }),
});
export type BlogPostChanged = typeof BlogPostChanged.Type;

// Events of iii's kind: only this worker calls them, others observe them. Atlassian offers webhooks to
// installed apps, not to a person's sign-in, so the worker asks, while something observes.
export const pageChanged = defineFunction({
  description:
    "Called by confluence once per page the account can see that was published or got a new version, on any of its sites. Observe it and filter on input.kind, input.space_id and input.account. Only confluence calls it. Read it with `confluence::pages::get` { id: page_id, site, account }.",
  id: "confluence::on-page-changed",
  input: PageChanged,
  output: PageChanged,
  private: true,
});

export const blogPostChanged = defineFunction({
  description:
    "Called by confluence once per blog post the account can see that was published or got a new version, on any of its sites. Observe it and filter on input.kind, input.space_id and input.account. Only confluence calls it. Read it with `confluence::blogposts::get` { id: blogpost_id, site, account }.",
  id: "confluence::on-blogpost-changed",
  input: BlogPostChanged,
  output: BlogPostChanged,
  private: true,
});

/** Deletes what the worker keeps about removed accounts. */
export const onAccountRemoved = accountRemoved("confluence");
