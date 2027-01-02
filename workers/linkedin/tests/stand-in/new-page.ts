// The profile page LinkedIn serves some accounts since autumn 2026, as far as it is known: class
// names are build hashes, there is no h1, and what stays is where links lead and how the cards are
// laid out. Built after the samples of pages other projects published, with made-up people.
import type { StandIn } from "./site.ts";

type Profile = StandIn["profile"];

/** What the new page shows besides the profile itself. */
export interface NewPage {
  readonly pronouns?: string;
  /** How the About card is: beside its edit link, marked as a card, or not drawn yet. */
  readonly about?: "marked" | "later";
  /** The roles say no dates, only where. */
  readonly undated?: boolean;
  /** A company that holds several roles, each a line of its own in one item. */
  readonly grouped?: readonly { readonly id: number; readonly title: string }[];
}

const longText = (text: string) =>
  `<p class="_a1"><span data-testid="expandable-text-box">${text}<button data-testid="expandable-text-button">…<span>more</span></button></span></p>`;

const aboutCard = (base: string, profile: Profile, as: NewPage["about"]) => {
  if (as === "later") {
    return "";
  }
  return as === "marked"
    ? `<div data-view-name="profile-card-about"><section><h2>About</h2>${longText(profile.about)}</section></div>`
    : `<div><div><div><h2>About</h2><div><a href="${base}/edit/forms/summary/new/"></a></div></div><div>${longText(profile.about)}</div></div></div>`;
};

export const newTop = (base: string, profile: Profile, shown: NewPage) =>
  `<div class="_0c1"><h2>3 new notices</h2><p>See all</p></div><main class="_9d2"><section aria-label="Primary content">
<div><section componentkey="5f0c"><a href="${base}/" componentkey="topcard-logo-image-referencekey"><figure></figure></a>
<div><div><div><div><div><div><h2 class="_77e">${profile.name}</h2></div></div>${shown.pronouns === undefined ? "" : `<p>${shown.pronouns}</p>`}<div><a href="/trust/verification/"><div><p>Verify in 2 minutes</p></div></a></div></div>
<p>${profile.headline}</p><p>Acme · Example University</p><div><p>Exampleville</p><p>·</p><p><a href="${base}/overlay/contact-info/">Contact info</a></p></div></div></div></div></section></div>
<div><div><div><h2>Activity</h2></div><div>${longText("A post of somebody else.")}</div></div></div>${aboutCard(
    base,
    profile,
    shown.about
  )}</section></main>`;

const role = (
  base: string,
  key: string,
  r: readonly [string, string, string | undefined]
) =>
  `<div componentkey="entity-collection-item-${key}"><a href="https://www.linkedin.com/company/1/"><figure></figure></a><a href="${base}/details/experience/edit/forms/position/${key}/"><div><div><div><p>${r[0]}</p><p>${r[1]}</p></div></div>${r[2] === undefined ? "" : `<p>${r[2]}</p>`}<p>8001 Exampleville · Hybrid</p></div></a><p>A note of LinkedIn's</p></div>`;

const LISTS = {
  education: (base: string, { schools }: Profile) =>
    `<div data-testid="profile_EducationDetailsSection_x"><div><p>Education</p></div>${[
      ...schools,
    ]
      .map(
        ([key, s]) =>
          `<div><a href="${base}/details/education/edit/forms/${key}/"><div><div><p>${s.school}</p><p>${s.degree}</p></div><p>${s.start} – ${s.end}</p></div></a></div>`
      )
      .join("")}</div>`,
  experience: (
    base: string,
    { roles }: Profile,
    { grouped, undated }: NewPage
  ) =>
    [...roles]
      .map(([key, r]) =>
        role(base, key, [
          r.title,
          `${r.company} · ${r.employment}`,
          undated === true ? undefined : `${r.start} - ${r.end ?? "Present"}`,
        ])
      )
      .join("<hr>") +
    (grouped === undefined
      ? ""
      : `<div componentkey="entity-collection-item-g"><a href="https://www.linkedin.com/company/2/"><p>Initech</p><p>4 yrs</p></a><ul>${grouped
          .map(
            ({ id, title }) =>
              `<li><a href="${base}/details/experience/edit/forms/position/${id}/"><div><p>${title}</p><p>2017 - 2019</p></div></a></li>`
          )
          .join("")}</ul></div>`),
  featured: () => `<div><p>Featured</p></div>`,
  skills: (base: string, { skills }: Profile) =>
    [...skills]
      .map(
        ([key, name]) =>
          `<div componentkey="com.linkedin.sdui.profile.skillRow${key}"><div><p><span>${name}</span></p><div role="list"><p>Acme</p></div></div><a href="${base}/details/skills/edit/forms/${key}/">Edit</a></div><div componentkey="com.linkedin.sdui.profile.skillDivider"><hr></div>`
      )
      .join(""),
} satisfies Record<
  string,
  (base: string, profile: Profile, shown: NewPage) => string
>;

const DETAILS =
  /\/details\/(?<section>education|experience|featured|skills)\/$/u;

/** The new page at `path` of the profile at `base`, when it is one of those. */
export const newPageAt = (
  base: string,
  path: string,
  profile: Profile,
  shown: NewPage
) => {
  if (path === `${base}/`) {
    return newTop(base, profile, shown);
  }
  const section = DETAILS.exec(path)?.groups?.section;
  const list = Object.entries(LISTS).find(([name]) => name === section)?.[1];
  return list === undefined
    ? undefined
    : `<section aria-label="Primary content">${list(base, profile, shown)}</section>`;
};
