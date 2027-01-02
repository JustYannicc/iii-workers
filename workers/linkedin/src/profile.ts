// Reading the profile, and what every change needs first: the profile's address, and what an
// entry's form shows now, so the sentence a person approves names the entry they know.
import { Context, Effect, Layer, Schema } from "effect";
import type { Types } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { PageChanged, UnexpectedPage } from "web-sessions/site";
import type { Field, Step } from "web-sessions/site";

import { getProfile } from "./contracts.ts";
import { detailsPath, ENTRY, idOf, ME, PROFILE, vanityOf } from "./pages.ts";
import { settings } from "./settings.ts";
import type { Section } from "./shapes.ts";
import { linkedin } from "./site.ts";
import { appears, go } from "./steps.ts";

/** A profile as a change needs it: its address, and the web-sessions account it is signed in as. */
export interface Known {
  /** The profile's address (`example-person-000` in /in/example-person-000/). */
  readonly name: string;
  /** The account web-sessions ran as, named even when the call named none: a save is bound to it. */
  readonly account: string;
}

/**
 * Each account's profile address, learned from `/in/me/` and kept in memory. A run's steps name
 * literal paths, and learning it costs a run of its own at the person's pace, so it is learned
 * once per account and again only when its pages are gone.
 */
export class Vanities extends Context.Service<Vanities, Map<string, Known>>()(
  "linkedin/Vanities"
) {
  static readonly layer = Layer.sync(Vanities, () => new Map<string, Known>());
}

const Shown = Schema.NullOr(Schema.String);
const Shows = Schema.Record(Schema.String, Shown);

export const asAccount = (account: string | undefined) =>
  account === undefined ? {} : { account };

const keyOf = (account: string | undefined) => account ?? "";

/** The address read off `/in/me/`, which LinkedIn sends to the member's own profile. */
const learned = (
  account: string | undefined,
  ranAs: string,
  link: string | null | undefined
) =>
  Effect.gen(function* learn() {
    const name = vanityOf(link ?? null);
    if (name === null || name === "me") {
      return yield* new UnexpectedPage({
        site: linkedin.site.id,
        what: "the profile's address",
      });
    }
    const known: Known = { account: ranAs, name };
    (yield* Vanities).set(keyOf(account), known);
    return known;
  });

const link = { link: { attr: "href", css: PROFILE.link } };

/** The profile's address for the account, and the account web-sessions runs as. */
export const vanity = (account: string | undefined) =>
  Effect.gen(function* lookUp() {
    const cached = (yield* Vanities).get(keyOf(account));
    if (cached !== undefined) {
      return cached;
    }
    const ran = yield* linkedin.run({
      ...asAccount(account),
      intent: "read",
      steps: [go(ME), { as: "me", do: "read", fields: link }],
    });
    const me = yield* linkedin.as(
      Shows,
      "the profile's address"
    )(ran.results.me);
    return yield* learned(account, ran.account, me.link);
  });

/**
 * Runs `use` with the account's profile address. When the first page of a run is not as
 * expected, the address may have changed, so it is learned again on the next call.
 */
export const withVanity = <A, E, R>(
  account: string | undefined,
  use: (known: Known) => Effect.Effect<A, E, R>
) =>
  Effect.gen(function* withName() {
    const known = yield* Vanities;
    return yield* use(yield* vanity(account)).pipe(
      Effect.tapError((failure) =>
        Effect.sync(() => {
          if (failure instanceof PageChanged && failure.step <= 2) {
            known.delete(keyOf(account));
          }
        })
      )
    );
  });

/**
 * What a form was sent with: attributes of its controls (an input's value, a box's checked). It
 * names an entry and says which boxes start ticked; what is saved is read live, right before Save.
 */
export const shownOn = (
  account: string | undefined,
  path: string,
  ready: string,
  fields: Readonly<Record<string, Field>>,
  ms: number
) =>
  Effect.gen(function* show() {
    const { results } = yield* linkedin.run({
      ...asAccount(account),
      intent: "read",
      steps: [go(path), appears(ready, ms), { as: "form", do: "read", fields }],
    });
    return yield* linkedin.as(Shows, "an edit form")(results.form);
  });

// ── linkedin::profile::get ───────────────────────────────────────────────────────────────────

const LISTS: readonly Section[] = [
  "experience",
  "education",
  "skills",
  "featured",
];

const Entries = Schema.Array(
  Schema.Struct({ edit: Shown, first: Shown, second: Shown, third: Shown })
);
type Entry = (typeof Entries.Type)[number] & { readonly id: string | null };

const Top = Schema.Struct({
  about: Shown,
  details: Shown,
  headline: Shown,
  link: Shown,
  name: Shown,
  open: Shown,
  titles: Shown,
});

/** The top of the profile, read at `/in/me/`, with the profile's own address. */
const readTop: Step[] = [
  go(ME),
  {
    as: "top",
    do: "read",
    fields: {
      ...link,
      about: { css: PROFILE.about },
      details: { css: PROFILE.openToWork.details },
      headline: { css: PROFILE.headline },
      name: { css: PROFILE.name },
      open: { attr: "data-view-name", css: PROFILE.openToWork.card },
      titles: { css: PROFILE.openToWork.titles },
    },
  },
];

const readList = (name: string, section: Section, ms: number): Step[] => [
  go(detailsPath(name, section)),
  appears(`${ENTRY.item}, ${ENTRY.empty}`, ms),
  {
    as: section,
    do: "read",
    each: ENTRY.item,
    fields: {
      edit: { attr: "href", css: ENTRY.edit },
      first: { css: ENTRY.lines.first },
      second: { css: ENTRY.lines.second },
      third: { css: ENTRY.lines.third },
    },
  },
];

/**
 * Reads pages, waiting for each list. A wait that runs out is no failure: what an empty list shows
 * is not known for sure, so the same pages are read once more without waiting, as they are.
 */
const readPages = (account: string | undefined, steps: readonly Step[]) => {
  const run = (all: readonly Step[]) =>
    linkedin.run({ ...asAccount(account), intent: "read", steps: [...all] });
  return run(steps).pipe(
    Effect.catchTag("PageChanged", (changed) =>
      steps[changed.step - 1]?.do === "wait"
        ? run(steps.filter((step) => step.do !== "wait"))
        : Effect.fail(changed)
    )
  );
};

/** The profile as linkedin::profile::get reads it; a save reads it back with this too. */
export const readProfile = (input: typeof getProfile.input.Type) =>
  Effect.gen(function* read() {
    const log = yield* EvlogLogger;
    const { save_wait_ms } = yield* settings.get;
    const lists = LISTS.filter((s) => input.sections?.includes(s) ?? true);
    log.set({ linkedin: { lists } });
    const known = (yield* Vanities).get(keyOf(input.account))?.name;
    // With the address known, one run reads everything; else the top first, which gives it.
    const first = yield* readPages(input.account, [
      ...readTop,
      ...(known === undefined
        ? []
        : lists.flatMap((section) => readList(known, section, save_wait_ms))),
    ]);
    const top = yield* linkedin.as(
      Top,
      "the top of the profile"
    )(first.results.top);
    const { name } = yield* learned(input.account, first.account, top.link);
    // LinkedIn lets nobody be without a name: none read means that nothing else was either, which
    // an empty profile would hide.
    if (top.name === null || top.name.trim() === "") {
      return yield* new UnexpectedPage({
        site: linkedin.site.id,
        what: "the top of the profile (no name was found on it, so nothing of it was read)",
      });
    }
    const results =
      known === undefined && lists.length > 0
        ? (yield* readPages(
            input.account,
            lists.flatMap((section) => readList(name, section, save_wait_ms))
          )).results
        : first.results;
    const list = <Row>(section: Section, row: (entry: Entry) => Row) =>
      lists.includes(section)
        ? linkedin
            .as(
              Entries,
              `the ${section} list`
            )(results[section])
            .pipe(
              Effect.map((entries) =>
                entries.map((e) => row({ ...e, id: idOf(e.edit) }))
              )
            )
        : Effect.succeed(undefined);
    const experience = yield* list("experience", (e) => ({
      company: e.second,
      dates: e.third,
      id: e.id,
      title: e.first,
    }));
    const education = yield* list("education", (e) => ({
      dates: e.third,
      degree: e.second,
      id: e.id,
      school: e.first,
    }));
    const skills = yield* list("skills", (e) => ({ id: e.id, name: e.first }));
    const featured = yield* list("featured", (e) => ({
      detail: e.second,
      id: e.id,
      title: e.first,
    }));
    log.set({ linkedin: { open_to_work: top.open !== null } });
    // A list not read stays out of the profile, never there as `undefined`.
    const profile: Types.Mutable<typeof getProfile.output.Type> = {
      about: top.about,
      account: first.account,
      headline: top.headline,
      name: top.name,
      open_to_work: {
        details: top.details,
        open: top.open !== null,
        titles: top.titles,
      },
      // A loaded page gives no proof that scrolling would reveal nothing else.
      possibly_more: lists,
      profile: name,
    };
    if (experience !== undefined) {
      profile.experience = experience;
    }
    if (education !== undefined) {
      profile.education = education;
    }
    if (skills !== undefined) {
      profile.skills = skills;
    }
    if (featured !== undefined) {
      profile.featured = featured;
    }
    return profile;
  });

export const getProfileLive = implement(getProfile, readProfile);
