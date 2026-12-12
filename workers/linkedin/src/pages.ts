// LinkedIn's pages as this worker sees them: where each profile form lives and what its controls
// are. Everything that breaks when LinkedIn changes its markup is in this file, so a PageChanged
// names one place to fix. Selectors match on the stable tail of LinkedIn's generated ids and on
// attributes, never on words, so they hold in any interface language.
import type { Section, Visibility } from "./shapes.ts";

/** The profile's own address: `/in/me/` sends a signed-in member to theirs. */
export const ME = "/in/me/";

export const detailsPath = (vanity: string, section: Section) =>
  `/in/${vanity}/details/${section}/`;
export const formPath = (vanity: string, form: Form, id = "new") =>
  `/in/${vanity}/edit/forms/${form}/${id}/`;
export const introPath = (vanity: string) => `/in/${vanity}/edit/intro/`;
export const aboutPath = (vanity: string) => `/in/${vanity}/edit/about/`;
export const openToWorkPath = (vanity: string) =>
  `/in/${vanity}/opportunities/job-opportunities/edit/`;
export const postPath = (urn: string) => `/feed/update/${urn}/`;

/** The edit form each section's entries open in, and the id in its address. */
export const FORM = {
  education: "education",
  experience: "position",
  featured: "featured",
  skills: "skills",
} as const satisfies Record<Section, string>;

/** The edit forms: an entry's, and the one that features a link. */
export type Form = (typeof FORM)[Section] | "featured/link";

/** A form field: LinkedIn's ids end in the field's name (`…-profileEditFormElement-…-title`). */
const field = (tag: string, name: string) =>
  `${tag}[id*="profileEditFormElement"][id$="-${name}"]`;

/** The open edit dialog and its buttons. */
export const DIALOG = {
  /** The confirmation LinkedIn asks for before deleting. */
  confirm: '[role="alertdialog"] button[data-test-dialog-primary-btn]',
  delete:
    '.artdeco-modal button[data-test-delete-button], .artdeco-modal button[id$="-delete"]',
  open: ".artdeco-modal",
  save: '.artdeco-modal button[data-view-name="profile-form-save"]',
};

export const PROFILE = {
  about: '#about ~ div .inline-show-more-text span[aria-hidden="true"]',
  headline: "main .pv-text-details__left-panel .text-body-medium",
  /**
   * The top card's "Contact info" link, which names the profile's own address whatever address
   * was asked for. Not the page's canonical `<link>`: web-sessions withholds every `link` element.
   */
  link: 'main a[href*="/overlay/contact-info/"]',
  name: "main h1",
  openToWork: {
    card: 'section[data-view-name="profile-card-open-to-work"]',
    details: 'section[data-view-name="profile-card-open-to-work"] .t-14',
    titles: 'section[data-view-name="profile-card-open-to-work"] .t-bold',
  },
} as const;

/** One entry on a details page: a list item with its own edit link. */
export const ENTRY = {
  edit: 'a[href*="/edit/forms/"]',
  item: "main li.pvs-list__paged-list-item",
  lines: {
    first: '.t-bold span[aria-hidden="true"]',
    second: '.t-14.t-normal:not(.t-black--light) span[aria-hidden="true"]',
    third: '.t-14.t-normal.t-black--light span[aria-hidden="true"]',
  },
} as const;

export const EXPERIENCE = {
  company: field("input", "requiredCompany"),
  current: field("input", "currentPosition"),
  description: field("textarea", "description"),
  employmentType: field("select", "employmentStatus"),
  endMonth: field("select", "dateRange-end-date"),
  endYear: field("select", "dateRange-end-date-year"),
  location: field("input", "geoPositionLocation"),
  locationType: field("select", "locationType"),
  startMonth: field("select", "dateRange-start-date"),
  startYear: field("select", "dateRange-start-date-year"),
  title: field("input", "title"),
} as const;

export const EDUCATION = {
  activities: field("textarea", "activitiesAndSocieties"),
  degree: field("input", "degree"),
  description: field("textarea", "description"),
  endMonth: field("select", "dateRange-end-date"),
  endYear: field("select", "dateRange-end-date-year"),
  field: field("input", "fieldOfStudy"),
  grade: field("input", "grade"),
  school: field("input", "school"),
  startMonth: field("select", "dateRange-start-date"),
  startYear: field("select", "dateRange-start-date-year"),
} as const;

/**
 * The switch on a new role's or school's form that tells the person's network about it ("Share
 * with network", "Notify network"): a checkbox whose `checked` says it is on. LinkedIn's form is
 * known to start with it on.
 */
export const SHARE = field("input", "shareWithNetwork");

export const INTRO = { headline: field("textarea", "headline") } as const;
export const ABOUT = { summary: field("textarea", "summary") } as const;
export const SKILL = { name: field("input", "skill") } as const;

/** A typeahead's first suggestion, which LinkedIn wants chosen. */
export const SUGGESTION = '[role="listbox"] [role="option"]';

export const FEATURED = {
  description: field("textarea", "description"),
  title: field("input", "title"),
  url: field("input", "url"),
} as const;

export const OPEN_TO_WORK = {
  delete: ".artdeco-modal button[data-test-open-to-work-delete]",
  title: field("input", "jobTitles"),
  /** The radio button for who sees it, by the value LinkedIn gives each. */
  visibility: {
    all_members:
      '.artdeco-modal input[type="radio"][value="ALL_LINKEDIN_MEMBERS"]',
    recruiters_only:
      '.artdeco-modal input[type="radio"][value="RECRUITERS_ONLY"]',
  } satisfies Record<Visibility, string>,
} as const;

/**
 * A post: who wrote it and what it says, as its page shows them; its control menu, and the menu's
 * "feature on top of profile" item, which LinkedIn offers on the member's own posts only.
 */
export const POST = {
  author: "main .update-components-actor__title",
  feature:
    '.feed-shared-control-menu__content [data-control-name="feature_post"]',
  menu: "button.feed-shared-control-menu__trigger",
  text: "main .update-components-text",
} as const;

/** The last number in an edit link: LinkedIn's id of the entry. */
export const idOf = (href: string | null): string | null =>
  href === null
    ? null
    : (/\/(?<id>\d+)\/?(?:[?#].*)?$/u.exec(href)?.groups?.id ?? null);

/** The vanity name in a profile address (`https://www.linkedin.com/in/example-person-000/` → `example-person-000`). */
export const vanityOf = (href: string | null): string | null =>
  href === null
    ? null
    : (/\/in\/(?<name>[^/?#]+)/u.exec(href)?.groups?.name ?? null);
