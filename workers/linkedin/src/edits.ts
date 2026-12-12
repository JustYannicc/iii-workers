// Each change as a sentence and the steps that make it: the form opened, what its preview reads
// before anything is typed or clicked, and the steps that act (the form filled in, then saved).
// Pure: given the profile's address, the call's input and what the form showed, the same change
// always reads and runs the same way, so its save meets the preview its preview function showed.
// Roles and schools are in entries.ts.
import type { Field, Step } from "web-sessions/site";

import type { previewAddFeatured, previewSetOpenToWork } from "./contracts.ts";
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
import {
  appears,
  click,
  confirmDelete,
  fill,
  go,
  goes,
  pick,
  save,
  text,
  value,
} from "./steps.ts";
import { listed, quoted, said, SEEN } from "./words.ts";

export interface Change {
  /** The change in words: what the profile says once saved, as the person approves it. */
  readonly change: string;
  /** The form opened and waited for: going and waiting only, so nothing acts before the preview. */
  readonly open: readonly Step[];
  /** What the preview reads off the form: the entry the change lands on, as LinkedIn shows it. */
  readonly shows: Readonly<Record<string, Field>>;
  /** Everything that acts, after the preview: the form filled in, saved, and LinkedIn done. */
  readonly acts: readonly Step[];
}

export const headline = (vanity: string, to: string, ms: number): Change => ({
  acts: [fill(INTRO.headline, to), ...save(ms)],
  change: `Set the LinkedIn headline to ${quoted(to)}`,
  open: [go(introPath(vanity)), appears(INTRO.headline, ms)],
  shows: { headline: text(INTRO.headline) },
});

export const about = (vanity: string, to: string, ms: number): Change => ({
  acts: [fill(ABOUT.summary, to), ...save(ms)],
  change: `Set the LinkedIn About section to ${quoted(to)}`,
  open: [go(aboutPath(vanity)), appears(ABOUT.summary, ms)],
  shows: { about: text(ABOUT.summary) },
});

// ── Removing, skills, open to work, featured ─────────────────────────────────────────────────

/** Removing an entry: its form, Delete, and LinkedIn's confirmation. */
export const removal = (
  vanity: string,
  form: Form,
  id: string,
  named: {
    readonly label: string;
    readonly fields: Readonly<Record<string, Field>>;
  },
  ms: number
): Change => ({
  acts: confirmDelete(ms),
  change: `Remove ${named.label} from the LinkedIn profile`,
  open: [go(formPath(vanity, form, id)), appears(DIALOG.delete, ms)],
  shows: named.fields,
});

export const skill = (vanity: string, name: string, ms: number): Change => ({
  acts: [...pick(SKILL.name, name, ms), ...save(ms)],
  change: `Add the skill ${quoted(name)} to the LinkedIn profile`,
  open: [go(formPath(vanity, "skills")), appears(SKILL.name, ms)],
  shows: { skill: value(SKILL.name) },
});

export const openToWork = (
  vanity: string,
  input: typeof previewSetOpenToWork.input.Type,
  ms: number
): Change => {
  if (!input.open) {
    return {
      acts: confirmDelete(ms, OPEN_TO_WORK.delete),
      change: "Turn Open to work off on the LinkedIn profile",
      open: [go(openToWorkPath(vanity)), appears(OPEN_TO_WORK.delete, ms)],
      shows: { delete: text(OPEN_TO_WORK.delete) },
    };
  }
  const titles = input.titles ?? [];
  // The input's check makes a visibility required to turn it on.
  const visibility = input.visibility ?? "recruiters_only";
  return {
    acts: [
      ...titles.flatMap((t) => pick(OPEN_TO_WORK.title, t, ms)),
      click(OPEN_TO_WORK.visibility[visibility]),
      ...save(ms),
    ],
    change: `Turn Open to work on on the LinkedIn profile, seen by ${SEEN[visibility]}${titles.length === 0 ? "" : `, adding the roles ${listed(titles.map(quoted))}`}`,
    open: [go(openToWorkPath(vanity)), appears(OPEN_TO_WORK.title, ms)],
    shows: { visibility: value(OPEN_TO_WORK.visibility[visibility]) },
  };
};

/**
 * Featuring one of the member's own posts, from the post's own menu. The preview reads the post
 * as the page shows it, before the menu is opened; the menu offers to feature the post only on
 * the member's own, while it is not featured, so a post that is not ends in PageChanged.
 */
export const featuredPost = (post: string, ms: number): Change => ({
  acts: [
    click(POST.menu),
    appears(POST.feature, ms),
    click(POST.feature),
    goes(POST.feature, ms),
  ],
  change: `Feature the post ${post} at the top of the LinkedIn profile`,
  open: [go(postPath(post)), appears(POST.menu, ms)],
  shows: { author: text(POST.author), text: text(POST.text) },
});

export const featuredLink = (
  vanity: string,
  item: Extract<
    (typeof previewAddFeatured.input.Type)["item"],
    { kind: "link" }
  >,
  ms: number
): Change => {
  const extra = [
    ...said(item.description, (v) => `description ${quoted(v)}`),
    ...said(item.title, (v) => `title ${quoted(v)}`),
  ];
  return {
    acts: [
      fill(FEATURED.url, item.url),
      appears(FEATURED.title, ms),
      ...(item.title === undefined ? [] : [fill(FEATURED.title, item.title)]),
      ...(item.description === undefined
        ? []
        : [fill(FEATURED.description, item.description)]),
      ...save(ms),
    ],
    change: `Feature the link ${item.url} on the LinkedIn profile${extra.length === 0 ? "" : `, with ${listed(extra)}`}`,
    open: [go(formPath(vanity, "featured/link")), appears(FEATURED.url, ms)],
    shows: { url: value(FEATURED.url) },
  };
};
