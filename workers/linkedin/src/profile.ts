// Reading the profile, and what every change needs first: the profile's address, and what an
// entry's form shows now, so the sentence a person approves names the entry they know.
import { Context, Effect, Layer, Schema } from "effect";
import type { Types } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { PageChanged, UnexpectedPage } from "web-sessions/site";
import type { Field } from "web-sessions/site";

import { getProfile } from "./contracts.ts";
import { idOf, ME, vanityOf } from "./pages.ts";
import {
  datesIn,
  Entries,
  Grouped,
  GROUPED,
  PROFILE_LINK,
  readList,
  readTop,
  rowOf,
  Top,
  topOf,
} from "./profile-page.ts";
import type { Row } from "./profile-page.ts";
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
      steps: [go(ME), { as: "me", do: "read", fields: { link: PROFILE_LINK } }],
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

type Results = Effect.Success<ReturnType<typeof linkedin.run>>["results"];

/**
 * Reads lists in one run, waiting on each page for an entry or the empty list it knows. When one
 * shows neither, its page is not as expected: the others are read without it, and it is left out,
 * since an empty list would say that the person has nothing there.
 */
const readLists = (
  account: string | undefined,
  name: string,
  sections: readonly Section[],
  ms: number
) =>
  Effect.gen(function* reading() {
    let left = sections;
    while (left.length > 0) {
      const steps = left.flatMap((section) =>
        readList(name, section, ms).map((step) => ({ section, step }))
      );
      const ran = yield* linkedin
        .run({
          ...asAccount(account),
          intent: "read",
          steps: steps.map(({ step }) => step),
        })
        .pipe(Effect.result);
      if (ran._tag === "Success") {
        return ran.success.results;
      }
      const { failure } = ran;
      const at =
        failure instanceof PageChanged ? steps[failure.step - 1] : undefined;
      if (at?.step.do !== "wait") {
        return yield* Effect.fail(failure);
      }
      left = left.filter((section) => section !== at.section);
    }
    const none: Results = {};
    return none;
  });

/** The profile as linkedin::profile::get reads it; a save reads it back with this too. */
export const readProfile = (input: typeof getProfile.input.Type) =>
  Effect.gen(function* read() {
    const log = yield* EvlogLogger;
    const { save_wait_ms } = yield* settings.get;
    const lists = LISTS.filter((s) => input.sections?.includes(s) ?? true);
    log.set({ linkedin: { lists } });
    const first = yield* linkedin.run({
      ...asAccount(input.account),
      intent: "read",
      steps: readTop,
    });
    const shown = yield* linkedin.as(
      Top,
      "the top of the profile"
    )(first.results.top);
    const { name } = yield* learned(input.account, first.account, shown.link);
    const top = topOf(shown);
    // LinkedIn lets nobody be without a name: none read means that nothing else was either, which
    // an empty profile would hide.
    if (top === undefined) {
      return yield* new UnexpectedPage({
        site: linkedin.site.id,
        what: "the top of the profile (no name was found on it, so nothing of it was read)",
      });
    }
    // Featured is read apart: what it shows when it is empty is the least known, and the new page
    // has nothing to find it by.
    const plain = lists.filter((section) => section !== "featured");
    const featuredToo = lists.filter(
      (section) => section === "featured" && !top.isNew
    );
    const results = {
      ...(yield* readLists(input.account, name, plain, save_wait_ms)),
      ...(yield* readLists(input.account, name, featuredToo, save_wait_ms)),
    };
    const isRead = (section: Section) => results[section] !== undefined;
    const list = <Item>(section: Section, row: (entry: Row) => Item) =>
      isRead(section)
        ? linkedin
            .as(
              Entries,
              `the ${section} list`
            )(results[section])
            .pipe(Effect.map((entries) => entries.map((e) => row(rowOf(e)))))
        : Effect.succeed(undefined);
    const experience = yield* list("experience", (e) => ({
      company: e.second,
      dates: e.third,
      id: e.id,
      title: e.first,
    }));
    const grouped = isRead("experience")
      ? yield* linkedin.as(Grouped, "the experience list")(results[GROUPED])
      : [];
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
    const not_read = [
      ...top.not_read,
      ...lists.filter((section) => !isRead(section)),
    ];
    log.set({ linkedin: { new_page: top.isNew, not_read } });
    // A list not read stays out of the profile, never there as `undefined`.
    const profile: Types.Mutable<typeof getProfile.output.Type> = {
      ...top.shown,
      account: first.account,
      not_read,
      // A loaded page gives no proof that scrolling would reveal nothing else.
      possibly_more: lists.filter(isRead),
      profile: name,
    };
    if (experience !== undefined) {
      profile.experience = [
        ...experience,
        ...grouped.map(({ edit, second, third, title }) => ({
          company: null,
          dates: datesIn(second, third),
          id: idOf(edit),
          title,
        })),
      ];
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
