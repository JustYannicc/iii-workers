// Roles and schools, the profile's dated entries: each change as its sentence and the steps that
// make it on LinkedIn's form. Pure, as in edits.ts.
import type { Step } from "web-sessions/site";

import type {
  previewAddEducationByForm,
  previewAddExperienceByForm,
  previewEditEducation,
  previewEditExperience,
} from "./contracts.ts";
import type { Change } from "./edits.ts";
import { EDUCATION, EXPERIENCE, formPath, SHARE } from "./pages.ts";
import type { End } from "./shapes.ts";
import {
  appears,
  choose,
  click,
  date,
  fill,
  go,
  pick,
  save,
  value,
} from "./steps.ts";
import {
  EMPLOYMENT,
  entry,
  listed,
  LOCATION,
  quoted,
  said,
  sharing,
  until,
  when,
} from "./words.ts";

type Role = Omit<typeof previewEditExperience.input.Type, "account" | "id">;
type School = Omit<typeof previewEditEducation.input.Type, "account" | "id">;

// ── Sharing with the network ──────────────────────────────────────────────────────────────────

/** What a new entry's preview reads of the share toggle: whether it is on. */
const shareShown = { share: { attr: "checked", css: SHARE } };

/**
 * LinkedIn's share toggle, set explicitly: clicked only when it is not already as asked, which is
 * off unless the call asks for it on. `shown` is whether the form showed it on.
 */
const shareSteps = (share: boolean | undefined, shown: boolean): Step[] =>
  (share === true) === shown ? [] : [click(SHARE)];

// ── Experience ───────────────────────────────────────────────────────────────────────────────

/** What a role's preview reads: the role the form holds. */
const roleShown = {
  company: value(EXPERIENCE.company),
  title: value(EXPERIENCE.title),
};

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
  input: typeof previewAddExperienceByForm.input.Type,
  form: NewForm,
  ms: number
): Change => ({
  acts: [
    ...roleSteps(input, form.current, ms),
    ...shareSteps(input.share_with_network, form.shared),
    ...save(ms),
  ],
  change: `Add the role ${quoted(input.title)} at ${quoted(input.company)} to the LinkedIn experience, with ${listed(roleDetails(input))}, ${sharing(input.share_with_network)}`,
  open: [
    go(formPath(vanity, "position")),
    appears(EXPERIENCE.title, ms),
    appears(SHARE, ms),
  ],
  shows: { ...roleShown, ...shareShown },
});

export const editRole = (
  vanity: string,
  input: typeof previewEditExperience.input.Type,
  shown: {
    readonly title: string | null;
    readonly company: string | null;
    readonly current: boolean;
  },
  ms: number
): Change => ({
  acts: [...roleSteps(input, shown.current, ms), ...save(ms)],
  change: `Change ${entry("LinkedIn role", input.id, [shown.title, shown.company])}: ${listed(roleChanges(input))}`,
  open: [
    go(formPath(vanity, "position", input.id)),
    appears(EXPERIENCE.title, ms),
  ],
  shows: roleShown,
});

// ── Education ────────────────────────────────────────────────────────────────────────────────

/** What a school's preview reads: the school the form holds. */
const schoolShown = { school: value(EDUCATION.school) };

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
  input: typeof previewAddEducationByForm.input.Type,
  shared: boolean,
  ms: number
): Change => {
  const rest = [
    ...schoolDetails(input),
    ...said(input.start, (v) => `start ${when(v)}`),
  ];
  return {
    acts: [
      ...schoolSteps(input, ms),
      ...shareSteps(input.share_with_network, shared),
      ...save(ms),
    ],
    change: `Add the school ${quoted(input.school)} to the LinkedIn education${rest.length === 0 ? "" : `, with ${listed(rest)}`}, ${sharing(input.share_with_network)}`,
    open: [
      go(formPath(vanity, "education")),
      appears(EDUCATION.school, ms),
      appears(SHARE, ms),
    ],
    shows: { ...schoolShown, ...shareShown },
  };
};

export const editSchool = (
  vanity: string,
  input: typeof previewEditEducation.input.Type,
  shown: { readonly school: string | null },
  ms: number
): Change => ({
  acts: [...schoolSteps(input, ms), ...save(ms)],
  change: `Change ${entry("LinkedIn education", input.id, [shown.school])}: ${listed(schoolChanges(input))}`,
  open: [
    go(formPath(vanity, "education", input.id)),
    appears(EDUCATION.school, ms),
  ],
  shows: schoolShown,
});
