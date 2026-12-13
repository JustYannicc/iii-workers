// Each change as a sentence and the steps that make it: the form opened, the steps that fill it in
// (each marked prepares: they change only the open form, which only the person sees), the
// preview read right before Save with what it must read, and Save, the one step that commits.
// Pure: given the profile's address, the call's input and what the form was sent with, the same
// change always reads and runs the same way, so its save meets the preview its preview function
// showed. Roles and schools are in entries.ts.
import type { Step } from "web-sessions/site";

import type { previewAddFeatured } from "./contracts.ts";
import {
  aboutPath,
  ABOUT,
  DIALOG,
  FEATURED,
  formPath,
  INTRO,
  introPath,
  OPEN_TO_WORK,
  openToWorkPath,
  POST,
  postPath,
  SKILL,
} from "./pages.ts";
import type { Form } from "./pages.ts";
import type { Visibility } from "./shapes.ts";
import {
  allShown,
  appears,
  click,
  confirmDelete,
  fill,
  go,
  goes,
  on,
  pick,
  save,
  shown,
  typed,
} from "./steps.ts";
import type { Shown } from "./steps.ts";
import { listed, quoted, said, SEEN, seenBy } from "./words.ts";

export interface Change {
  /** The change in words: what the profile says once saved, as the person approves it. */
  readonly change: string;
  /** The form opened and waited for: going and waiting only. */
  readonly open: readonly Step[];
  /** What fills the form in before Save: each step that acts only builds the open form. */
  readonly prepare: readonly Step[];
  /**
   * The preview right before Save: the fields that hold what is published, each read live, and
   * what each must read, rebuilt from the call's own input.
   */
  readonly terms: Shown;
  /**
   * Who sees it: the field among `terms` that says so, where the form shows it (the share
   * switch, Open to work's choice), else stated as the person approves it (an argument).
   */
  readonly heard: { readonly field: string } | { readonly stated: string };
  /** Save, the one click that makes the change happen. */
  readonly commit: Extract<Step, { readonly do: "click" }>;
  /** What comes after Save: waiting for LinkedIn to close the form. */
  readonly after: readonly Step[];
}

export const headline = (
  vanity: string,
  to: string,
  audience: string,
  ms: number
): Change => ({
  ...save(ms),
  change: `Set the LinkedIn headline to ${quoted(to)}${seenBy(audience)}`,
  heard: { stated: audience },
  open: [go(introPath(vanity)), appears(INTRO.headline, ms)],
  prepare: [fill(INTRO.headline, to)],
  terms: shown("headline", typed(INTRO.headline), to),
});

export const about = (
  vanity: string,
  to: string,
  audience: string,
  ms: number
): Change => ({
  ...save(ms),
  change: `Set the LinkedIn About section to ${quoted(to)}${seenBy(audience)}`,
  heard: { stated: audience },
  open: [go(aboutPath(vanity)), appears(ABOUT.summary, ms)],
  prepare: [fill(ABOUT.summary, to)],
  terms: shown("about", typed(ABOUT.summary), to),
});

// ── Removing, skills, open to work, featured ─────────────────────────────────────────────────

/** An entry to remove, as the person names it: its kind, and the name its form must show. */
export interface Named {
  readonly kind: string;
  /** The field the name is read from, and the name as the call gives it. */
  readonly field: string;
  readonly css: string;
  readonly name: string;
}

/**
 * Removing an entry: its form, Delete, which only opens LinkedIn's confirmation, the entry's name
 * read on the form right before the confirmation's button, and that button.
 */
export const removal = (
  vanity: string,
  form: Form,
  id: string,
  named: Named,
  audience: string,
  ms: number
): Change => {
  const remove = confirmDelete(ms);
  return {
    after: remove.after,
    change: `Remove the ${named.kind} ${quoted(named.name)} (id ${id}) from the LinkedIn profile${seenBy(audience)}`,
    commit: remove.commit,
    heard: { stated: audience },
    open: [go(formPath(vanity, form, id)), appears(DIALOG.delete, ms)],
    prepare: remove.prepare,
    terms: shown(named.field, typed(named.css), named.name),
  };
};

export const skill = (
  vanity: string,
  name: string,
  audience: string,
  ms: number
): Change => ({
  ...save(ms),
  change: `Add the skill ${quoted(name)} to the LinkedIn profile${seenBy(audience)}`,
  heard: { stated: audience },
  open: [go(formPath(vanity, "skills")), appears(SKILL.name, ms)],
  prepare: pick(SKILL.name, name, ms),
  terms: shown("skill", typed(SKILL.name), name),
});

/**
 * Turning Open to work on: the roles typed into its typeahead (LinkedIn shows them as chips, not
 * read back), then who sees it chosen. That choice is read right before Save, as who sees it.
 */
export const openToWork = (
  vanity: string,
  input: {
    readonly visibility: Visibility;
    readonly titles?: readonly string[] | undefined;
  },
  ms: number
): Change => {
  const titles = input.titles ?? [];
  const chosen = OPEN_TO_WORK.visibility[input.visibility];
  return {
    ...save(ms),
    change: `Turn Open to work on on the LinkedIn profile, seen by ${SEEN[input.visibility]}${titles.length === 0 ? "" : `, adding the roles ${listed(titles.map(quoted))}`}`,
    heard: { field: "visibility" },
    open: [go(openToWorkPath(vanity)), appears(OPEN_TO_WORK.title, ms)],
    prepare: [
      ...titles.flatMap((t) => pick(OPEN_TO_WORK.title, t, ms)),
      click(chosen),
    ],
    // The choice the person approved is on, as the radio button reads it: the call's `open: true`.
    terms: shown("visibility", on(chosen), "true"),
  };
};

/**
 * Featuring one of the member's own posts, from the post's own menu. The menu offers to feature
 * the post only on the member's own, while it is not featured, so a post that is not ends in
 * PageChanged. The post's urn, which LinkedIn puts on it, is read right before the menu's item.
 */
export const featuredPost = (
  post: string,
  audience: string,
  ms: number
): Change => ({
  after: [goes(POST.feature, ms)],
  change: `Feature the post ${post} at the top of the LinkedIn profile${seenBy(audience)}`,
  commit: click(POST.feature),
  heard: { stated: audience },
  open: [go(postPath(post)), appears(POST.menu, ms)],
  prepare: [click(POST.menu), appears(POST.feature, ms)],
  terms: shown("post", { attr: "data-urn", css: POST.urn }, post),
});

export const featuredLink = (
  vanity: string,
  item: Extract<
    (typeof previewAddFeatured.input.Type)["item"],
    { kind: "link" }
  >,
  audience: string,
  ms: number
): Change => {
  const extra = [
    ...said(item.description, (v) => `description ${quoted(v)}`),
    ...said(item.title, (v) => `title ${quoted(v)}`),
  ];
  return {
    ...save(ms),
    change: `Feature the link ${item.url} on the LinkedIn profile${extra.length === 0 ? "" : `, with ${listed(extra)}`}${seenBy(audience)}`,
    heard: { stated: audience },
    open: [go(formPath(vanity, "featured/link")), appears(FEATURED.url, ms)],
    prepare: [
      fill(FEATURED.url, item.url),
      appears(FEATURED.title, ms),
      ...(item.title === undefined ? [] : [fill(FEATURED.title, item.title)]),
      ...(item.description === undefined
        ? []
        : [fill(FEATURED.description, item.description)]),
    ],
    // The title LinkedIn takes from the page is read only when the call replaces it.
    terms: allShown([
      shown("url", typed(FEATURED.url), item.url),
      shown("title", typed(FEATURED.title), item.title),
      shown("description", typed(FEATURED.description), item.description),
    ]),
  };
};
