// Roles and schools, the profile's dated entries: each change as its sentence and the steps that
// make it on LinkedIn's form. Pure, as in edits.ts.
import type { Step } from "web-sessions/site";

import type {
  previewAddEducation,
  previewAddExperience,
  previewEditEducation,
  previewEditExperience,
} from "./contracts.ts";
import type { Change } from "./edits.ts";
import { EDUCATION, EXPERIENCE, formPath, SHARE } from "./pages.ts";
import type { End } from "./shapes.ts";
import {
  allShown,
  appears,
  choose,
  click,
  date,
  dateShown,
  fill,
  go,
  on,
  pick,
  save,
  shown,
  typed,
} from "./steps.ts";
import type { Shown } from "./steps.ts";
import {
  EMPLOYMENT,
  entry,
  listed,
  LOCATION,
  quoted,
  said,
  seenBy,
  sharing,
  until,
  when,
} from "./words.ts";

type Role = Omit<
  typeof previewEditExperience.input.Type,
  "account" | "audience" | "id"
>;
type School = Omit<
  typeof previewEditEducation.input.Type,
  "account" | "audience" | "id"
>;

// ── Sharing with the network ──────────────────────────────────────────────────────────────────

/** Who a new entry is told to: the share switch, read live right before Save, as the call says. */
const shareShown = (share: boolean): Shown =>
  shown("share", on(SHARE), String(share));

/**
 * LinkedIn's share switch, set explicitly: clicked only when the form was not sent with it as
 * asked. `sent` is whether the form was sent with it on.
 */
const shareSteps = (share: boolean, sent: boolean): Step[] =>
  share === sent ? [] : [click(SHARE)];

// ── Experience ───────────────────────────────────────────────────────────────────────────────

/**
 * What a role's form reads right before Save, and what it must read: each field the call sets
 * that the form reads back as given. The employment type and the location type are chosen by
 * LinkedIn's words for them, and an end of present is a box, so those are not read back.
 */
const roleShown = (role: Role): Shown =>
  allShown([
    shown("title", typed(EXPERIENCE.title), role.title),
    shown("company", typed(EXPERIENCE.company), role.company),
    shown("location", typed(EXPERIENCE.location), role.location),
    shown("description", typed(EXPERIENCE.description), role.description),
    dateShown("start", EXPERIENCE.startMonth, EXPERIENCE.startYear, role.start),
    dateShown(
      "end",
      EXPERIENCE.endMonth,
      EXPERIENCE.endYear,
      role.end === "present" ? undefined : role.end
    ),
  ]);

/** What a role's change says, field by field, title and company aside. */
export const roleDetails = (role: Role) => [
  ...said(role.description, (v) => `description ${quoted(v)}`),
  ...said(role.employment_type, (v) => `employment type ${EMPLOYMENT[v]}`),
  ...said(role.end, (v) => `end ${until(v)}`),
  ...said(role.location, (v) => `location ${quoted(v)}`),
  ...said(role.location_type, (v) => `location type ${LOCATION[v]}`),
  ...said(role.start, (v) => `start ${when(v)}`),
];
export const roleChanges = (role: Role) => [
  ...said(role.company, (v) => `company ${quoted(v)}`),
  ...roleDetails(role),
  ...said(role.title, (v) => `title ${quoted(v)}`),
];

/** The "I am currently working in this role" box is ticked only when the end is present. */
const roleEnd = (end: End, current: boolean, ms: number): Step[] => {
  const want = end === "present";
  return [
    ...(want === current ? [] : [click(EXPERIENCE.current)]),
    ...(end === "present"
      ? []
      : [
          appears(EXPERIENCE.endYear, ms),
          ...date(EXPERIENCE.endMonth, EXPERIENCE.endYear, end),
        ]),
  ];
};

const roleSteps = (role: Role, current: boolean, ms: number): Step[] => [
  ...(role.title === undefined ? [] : [fill(EXPERIENCE.title, role.title)]),
  ...(role.company === undefined
    ? []
    : [fill(EXPERIENCE.company, role.company)]),
  ...(role.employment_type === undefined
    ? []
    : [choose(EXPERIENCE.employmentType, EMPLOYMENT[role.employment_type])]),
  ...(role.location === undefined
    ? []
    : pick(EXPERIENCE.location, role.location, ms)),
  ...(role.location_type === undefined
    ? []
    : [choose(EXPERIENCE.locationType, LOCATION[role.location_type])]),
  ...(role.start === undefined
    ? []
    : date(EXPERIENCE.startMonth, EXPERIENCE.startYear, role.start)),
  ...(role.end === undefined ? [] : roleEnd(role.end, current, ms)),
  ...(role.description === undefined
    ? []
    : [fill(EXPERIENCE.description, role.description)]),
];

/** What the new-entry form showed: the current-role box and the share toggle, each on or off. */
export interface NewForm {
  readonly current: boolean;
  readonly shared: boolean;
}

export const addRole = (
  vanity: string,
  input: typeof previewAddExperience.input.Type,
  form: NewForm,
  ms: number
): Change => ({
  ...save(ms),
  change: `Add the role ${quoted(input.title)} at ${quoted(input.company)} to the LinkedIn experience, with ${listed(roleDetails(input))}, ${sharing(input.share_with_network)}`,
  heard: { field: "share" },
  open: [
    go(formPath(vanity, "position")),
    appears(EXPERIENCE.title, ms),
    appears(SHARE, ms),
  ],
  prepare: [
    ...roleSteps(input, form.current, ms),
    ...shareSteps(input.share_with_network, form.shared),
  ],
  terms: allShown([roleShown(input), shareShown(input.share_with_network)]),
});

export const editRole = (
  vanity: string,
  input: typeof previewEditExperience.input.Type,
  sent: {
    readonly title: string | null;
    readonly company: string | null;
    readonly current: boolean;
  },
  ms: number
): Change => ({
  ...save(ms),
  change: `Change ${entry("LinkedIn role", input.id, [sent.title, sent.company])}: ${listed(roleChanges(input))}${seenBy(input.audience)}`,
  heard: { stated: input.audience },
  open: [
    go(formPath(vanity, "position", input.id)),
    appears(EXPERIENCE.title, ms),
  ],
  prepare: roleSteps(input, sent.current, ms),
  terms: roleShown(input),
});

// ── Education ────────────────────────────────────────────────────────────────────────────────

/** What a school's form reads right before Save, and what it must read: every field the call sets. */
const schoolShown = (school: School): Shown =>
  allShown([
    shown("school", typed(EDUCATION.school), school.school),
    shown("degree", typed(EDUCATION.degree), school.degree),
    shown("field_of_study", typed(EDUCATION.field), school.field_of_study),
    shown("grade", typed(EDUCATION.grade), school.grade),
    shown("activities", typed(EDUCATION.activities), school.activities),
    shown("description", typed(EDUCATION.description), school.description),
    dateShown("start", EDUCATION.startMonth, EDUCATION.startYear, school.start),
    dateShown("end", EDUCATION.endMonth, EDUCATION.endYear, school.end),
  ]);

/** What a school's change says, field by field, the school aside. */
export const schoolDetails = (school: School) => [
  ...said(school.activities, (v) => `activities ${quoted(v)}`),
  ...said(school.degree, (v) => `degree ${quoted(v)}`),
  ...said(school.description, (v) => `description ${quoted(v)}`),
  ...said(school.end, (v) => `end ${when(v)}`),
  ...said(school.field_of_study, (v) => `field of study ${quoted(v)}`),
  ...said(school.grade, (v) => `grade ${quoted(v)}`),
];
export const schoolChanges = (school: School) => [
  ...schoolDetails(school),
  ...said(school.school, (v) => `school ${quoted(v)}`),
  ...said(school.start, (v) => `start ${when(v)}`),
];

const schoolSteps = (school: School, ms: number): Step[] => [
  ...(school.school === undefined
    ? []
    : pick(EDUCATION.school, school.school, ms)),
  ...(school.degree === undefined
    ? []
    : [fill(EDUCATION.degree, school.degree)]),
  ...(school.field_of_study === undefined
    ? []
    : [fill(EDUCATION.field, school.field_of_study)]),
  ...(school.start === undefined
    ? []
    : date(EDUCATION.startMonth, EDUCATION.startYear, school.start)),
  ...(school.end === undefined
    ? []
    : date(EDUCATION.endMonth, EDUCATION.endYear, school.end)),
  ...(school.grade === undefined ? [] : [fill(EDUCATION.grade, school.grade)]),
  ...(school.activities === undefined
    ? []
    : [fill(EDUCATION.activities, school.activities)]),
  ...(school.description === undefined
    ? []
    : [fill(EDUCATION.description, school.description)]),
];

export const addSchool = (
  vanity: string,
  input: typeof previewAddEducation.input.Type,
  shared: boolean,
  ms: number
): Change => {
  const rest = [
    ...schoolDetails(input),
    ...said(input.start, (v) => `start ${when(v)}`),
  ];
  return {
    ...save(ms),
    change: `Add the school ${quoted(input.school)} to the LinkedIn education${rest.length === 0 ? "" : `, with ${listed(rest)}`}, ${sharing(input.share_with_network)}`,
    heard: { field: "share" },
    open: [
      go(formPath(vanity, "education")),
      appears(EDUCATION.school, ms),
      appears(SHARE, ms),
    ],
    prepare: [
      ...schoolSteps(input, ms),
      ...shareSteps(input.share_with_network, shared),
    ],
    terms: allShown([schoolShown(input), shareShown(input.share_with_network)]),
  };
};

export const editSchool = (
  vanity: string,
  input: typeof previewEditEducation.input.Type,
  sent: { readonly school: string | null },
  ms: number
): Change => ({
  ...save(ms),
  change: `Change ${entry("LinkedIn education", input.id, [sent.school])}: ${listed(schoolChanges(input))}${seenBy(input.audience)}`,
  heard: { stated: input.audience },
  open: [
    go(formPath(vanity, "education", input.id)),
    appears(EDUCATION.school, ms),
  ],
  prepare: schoolSteps(input, ms),
  terms: schoolShown(input),
});
