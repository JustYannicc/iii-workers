// What stays the person's own and so runs without asking: watching something themselves, and a
// draft nobody else sees. The generated functions beside them can also name somebody else, or
// publish, and ask. None of these takes a field for anybody else, and any field they do not take is
// refused by its name.
import { openInput } from "atlassian";
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { PageSummary } from "./pages.ts";
import {
  account,
  bodyInput,
  ContentId,
  Failure,
  site,
  SpaceRef,
  Title,
} from "./shared.ts";

/** The engine names the caller in every call. */
const ALWAYS = "_caller_worker_id";

/** An input of these fields and no other: one it does not have is refused, never dropped. */
const onlyTheirs = <Fields extends Schema.Struct.Fields>(fields: Fields) => {
  const all = { ...fields, account, site };
  return openInput(all).check(
    Schema.makeFilter((input) => {
      const stranger = Object.keys(input).find(
        (name) => name !== ALWAYS && !Object.hasOwn(all, name)
      );
      return stranger === undefined
        ? true
        : `${JSON.stringify(stranger.slice(0, 60))} is not taken here: this is for the account itself only`;
    })
  );
};

const Watching = Schema.Struct({
  watching: Schema.Boolean.annotate({
    description: "Whether the account watches it from now on.",
  }),
});
const watching = (id: string, does: string, instead: string) => ({
  description: `${does} For the account itself, whom Confluence mails; for somebody else confluence::api-v1::${instead} asks the person.`,
  error: Failure,
  id: `confluence::${id}`,
  onBehalf: "nobody_else" as const,
  output: Watching,
});

const Thing = onlyTheirs({
  id: ContentId.annotate({
    description: "The page's, blog post's or other item's id.",
  }),
});
export const watchPage = defineFunction({
  title: "Watch a page",
  ...watching(
    "pages::watch",
    "Watches a Confluence page, blog post or other item.",
    "add-content-watcher"
  ),
  input: Thing,
});
export const unwatchPage = defineFunction({
  title: "Stop watching a page",
  ...watching(
    "pages::unwatch",
    "Stops watching a Confluence page, blog post or other item.",
    "remove-content-watcher"
  ),
  input: Thing,
});

const OneSpace = onlyTheirs({ space: SpaceRef });
export const watchSpace = defineFunction({
  title: "Watch a space",
  ...watching(
    "spaces::watch",
    "Watches all of a Confluence space.",
    "add-space-watcher"
  ),
  input: OneSpace,
});
export const unwatchSpace = defineFunction({
  title: "Stop watching a space",
  ...watching(
    "spaces::unwatch",
    "Stops watching a Confluence space.",
    "remove-space-watch"
  ),
  input: OneSpace,
});

const OneLabel = onlyTheirs({
  label: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(255)
  ).annotate({ description: "The label's name, such as release." }),
});
export const watchLabel = defineFunction({
  title: "Watch a label",
  ...watching(
    "labels::watch",
    "Watches a label: Confluence mails the account when something gets it.",
    "add-label-watcher"
  ),
  input: OneLabel,
});
export const unwatchLabel = defineFunction({
  title: "Stop watching a label",
  ...watching(
    "labels::unwatch",
    "Stops watching a label.",
    "remove-label-watcher"
  ),
  input: OneLabel,
});

/** Confluence made something, and did not say that it is a draft nobody else sees. */
export class MadeNotDraft extends Schema.TaggedError<MadeNotDraft>()(
  "MadeNotDraft",
  { id: Schema.String }
) {
  override get message() {
    return `Confluence made ${this.id}, but did not say that it is a draft. Others may see it: look at it, and confluence::pages::delete puts it in the trash.`;
  }
}

export const createDraft = defineFunction({
  title: "Create a draft",
  description:
    "Creates an unpublished draft of a new Confluence page or blog post, from text or storage format. Only the person can find it until they share or publish it, and nobody it mentions is told before that. Publishing it asks the person: confluence::api::update-page or confluence::api::update-blog-post with body.status current. So does changing the draft: the same with body.status draft and version 1.",
  error: Schema.Union([Failure, MadeNotDraft]),
  id: "confluence::drafts::create",
  input: onlyTheirs({
    ...bodyInput,
    kind: Schema.optionalKey(
      Schema.Literals(["page", "blogpost"]).annotate({
        description: "What it becomes once published; a page without it.",
      })
    ),
    parent_id: Schema.optionalKey(
      ContentId.annotate({
        description: "The page it goes under once published. Not for a post.",
      })
    ),
    space: SpaceRef,
    title: Title,
  }),
  onBehalf: "nobody_else",
  output: PageSummary,
});
