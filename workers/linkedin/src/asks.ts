// What each change to the profile takes, held to the line the person reads before it is saved: what
// changes, who sees it, on which account. A long text is cut in it with its length; what a call names
// and who is told never is, and a call with no room for all of it is refused, in its preview too.
import { Schema } from "effect";
import {
  approvalLine,
  asked,
  bare,
  cutAddress,
  cutSized,
  exact,
  joined,
  line,
  nothing,
  own,
  plainId,
  shorter,
} from "person-approval/line";
import type { Said } from "person-approval/line";
import { AccountName } from "web-sessions/contracts";

import {
  educationFields,
  EntryId,
  experienceFields,
  FeaturedItem,
  PROFILE_AUDIENCE,
  ProfileAudience as audience,
  ShareWithNetwork,
  Visibility,
} from "./shapes.ts";
import type { YearMaybeMonth } from "./shapes.ts";
import { EMPLOYMENT, LOCATION, MONTHS, SEEN } from "./words.ts";

export const account = Schema.optionalKey(AccountName);
const { optionalKey } = Schema;

const TOO_MUCH =
  "say less in one call, or let them make the change on LinkedIn themselves";

// ── Pieces of the lines ──────────────────────────────────────────────────────────────────────

/** A text of the person's own, with its length when it is cut. */
const text = (words: string) =>
  cutSized(words, shorter(own(" characters"), nothing));

/** Who sees it, where LinkedIn's form does not say: the one value `audience` has. */
const SEEN_BY = shorter(
  line`, seen by ${own(PROFILE_AUDIENCE)}`,
  own(", seen by all who can see the profile")
);

const told = (share: boolean) =>
  share
    ? own("SHARED with the person's network")
    : own("not shared with the person's network");

const at = ({ month, year }: YearMaybeMonth): Said => {
  const name = month === undefined ? undefined : MONTHS[month - 1];
  return name === undefined ? line`${year}` : line`${own(name)} ${year}`;
};

/** A field in words, when the call names it. */
const part = <A>(value: A | undefined, says: (named: A) => Said) =>
  value === undefined ? [] : [says(value)];

/** The fields named, behind `before`; nothing when there are none. */
const parts = (before: Said, fields: readonly Said[]) =>
  fields.length === 0 ? nothing : line`${before}${joined(fields)}`;

// ── Headline and About ───────────────────────────────────────────────────────────────────────

export const headlineAsk = asked(
  Schema.Struct({
    account,
    audience,
    headline: Schema.String.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(220)
    ),
  }),
  (input) =>
    approvalLine(
      line`Set the LinkedIn headline to ${text(input.headline)}${SEEN_BY}`,
      { account: input.account }
    ),
  undefined,
  TOO_MUCH
);

export const aboutAsk = asked(
  Schema.Struct({
    about: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2600)),
    account,
    audience,
  }),
  (input) =>
    approvalLine(
      line`Set the LinkedIn About section to ${text(input.about)}${SEEN_BY}`,
      { account: input.account }
    ),
  undefined,
  TOO_MUCH
);

// ── Roles and schools ────────────────────────────────────────────────────────────────────────

const roleFields = {
  company: optionalKey(experienceFields.company),
  description: optionalKey(experienceFields.description),
  employment_type: optionalKey(experienceFields.employment_type),
  end: optionalKey(experienceFields.end),
  location: optionalKey(experienceFields.location),
  location_type: optionalKey(experienceFields.location_type),
  start: optionalKey(experienceFields.start),
  title: optionalKey(experienceFields.title),
};
const RoleFields = Schema.Struct(roleFields);

/** What a role holds beside its title and company. */
const roleDetails = (role: typeof RoleFields.Type) => [
  ...part(role.start, (v) => line`from ${at(v)}`),
  ...part(role.end, (v) =>
    v === "present" ? own("to present") : line`to ${at(v)}`
  ),
  ...part(role.employment_type, (v) => own(EMPLOYMENT[v])),
  ...part(role.location_type, (v) => own(LOCATION[v])),
  ...part(role.location, (v) => line`location ${text(v)}`),
  ...part(role.description, (v) => line`description ${text(v)}`),
];

export const addRoleAsk = asked(
  Schema.Struct({
    ...roleFields,
    account,
    company: experienceFields.company,
    end: experienceFields.end,
    share_with_network: ShareWithNetwork,
    start: experienceFields.start,
    title: experienceFields.title,
  }),
  (input) =>
    approvalLine(
      line`Add the role ${text(input.title)} at ${text(input.company)} to the LinkedIn profile, ${told(input.share_with_network)}${parts(own(": "), roleDetails(input))}`,
      { account: input.account }
    ),
  undefined,
  TOO_MUCH
);

export const editRoleAsk = asked(
  Schema.Struct({ ...roleFields, account, audience, id: EntryId }),
  (input) =>
    approvalLine(
      line`Change the LinkedIn role with id ${plainId(input.id)}${SEEN_BY}${parts(
        own(": "),
        [
          ...part(input.title, (v) => line`title ${text(v)}`),
          ...part(input.company, (v) => line`company ${text(v)}`),
          ...roleDetails(input),
        ]
      )}`,
      { account: input.account }
    ),
  // An edit names a field the form reads back as given, which the save is held to.
  (role) =>
    [
      role.title,
      role.company,
      role.description,
      role.location,
      role.start,
    ].some((field) => field !== undefined) ||
    (role.end !== undefined && role.end !== "present")
      ? undefined
      : "name at least one of title, company, description, location, start or an end date: LinkedIn's form reads the employment type, the location type and an end of present back in words other than the call's",
  TOO_MUCH
);

const schoolFields = {
  activities: optionalKey(educationFields.activities),
  degree: optionalKey(educationFields.degree),
  description: optionalKey(educationFields.description),
  end: optionalKey(educationFields.end),
  field_of_study: optionalKey(educationFields.field_of_study),
  grade: optionalKey(educationFields.grade),
  school: optionalKey(educationFields.school),
  start: optionalKey(educationFields.start),
};
const SchoolFields = Schema.Struct(schoolFields);

/** What a school's entry holds beside the school. */
const schoolDetails = (school: typeof SchoolFields.Type) => [
  ...part(school.start, (v) => line`from ${at(v)}`),
  ...part(school.end, (v) => line`to ${at(v)}`),
  ...part(school.degree, (v) => line`degree ${text(v)}`),
  ...part(school.field_of_study, (v) => line`field of study ${text(v)}`),
  ...part(school.grade, (v) => line`grade ${text(v)}`),
  ...part(school.activities, (v) => line`activities ${text(v)}`),
  ...part(school.description, (v) => line`description ${text(v)}`),
];

export const addSchoolAsk = asked(
  Schema.Struct({
    ...schoolFields,
    account,
    school: educationFields.school,
    share_with_network: ShareWithNetwork,
  }),
  (input) =>
    approvalLine(
      line`Add the school ${text(input.school)} to the LinkedIn profile, ${told(input.share_with_network)}${parts(own(": "), schoolDetails(input))}`,
      { account: input.account }
    ),
  undefined,
  TOO_MUCH
);

export const editSchoolAsk = asked(
  Schema.Struct({ ...schoolFields, account, audience, id: EntryId }),
  (input) =>
    approvalLine(
      line`Change the LinkedIn education with id ${plainId(input.id)}${SEEN_BY}${parts(
        own(": "),
        [
          ...part(input.school, (v) => line`school ${text(v)}`),
          ...schoolDetails(input),
        ]
      )}`,
      { account: input.account }
    ),
  ({ account: _account, audience: _audience, id: _id, ...fields }) =>
    Object.values(fields).some((field) => field !== undefined)
      ? undefined
      : "name at least one of activities, degree, description, end, field_of_study, grade, school, start to change",
  TOO_MUCH
);

// ── Removing ─────────────────────────────────────────────────────────────────────────────────

/** An entry's name as linkedin::profile::get shows it, which its form must show for a removal. */
const named = (what: string) =>
  Schema.NonEmptyString.annotate({
    description: `The ${what} as linkedin::profile::get shows it beside the id; the entry's form must show exactly this right before Delete, or NotAsAgreed and nothing is removed`,
  });

/** An entry's removal: its name, and the id that tells it from one called the same. */
const removing = (kind: Said, name: string, id: string) =>
  line`Remove the ${kind} ${text(name)} (id ${plainId(id)}) from the LinkedIn profile${SEEN_BY}`;

export const removeRoleAsk = asked(
  Schema.Struct({
    account,
    audience,
    id: EntryId,
    title: named("role's title"),
  }),
  (input) =>
    approvalLine(removing(own("role"), input.title, input.id), {
      account: input.account,
    })
);

export const removeSchoolAsk = asked(
  Schema.Struct({ account, audience, id: EntryId, school: named("school") }),
  (input) =>
    approvalLine(removing(own("education"), input.school, input.id), {
      account: input.account,
    })
);

export const removeSkillAsk = asked(
  Schema.Struct({ account, audience, id: EntryId, name: named("skill") }),
  (input) =>
    approvalLine(removing(own("skill"), input.name, input.id), {
      account: input.account,
    })
);

export const removeFeaturedAsk = asked(
  Schema.Struct({
    account,
    audience,
    id: EntryId,
    title: named("featured item's title"),
  }),
  (input) =>
    approvalLine(removing(own("featured item"), input.title, input.id), {
      account: input.account,
    })
);

// ── Skills, Open to work, featured ───────────────────────────────────────────────────────────

export const addSkillAsk = asked(
  Schema.Struct({
    account,
    audience,
    name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(80)),
  }),
  (input) =>
    approvalLine(
      line`Add the skill ${exact(input.name)} to the LinkedIn profile${SEEN_BY}`,
      { account: input.account }
    )
);

/**
 * Why no role can be named: LinkedIn turns each into a chip of its own suggestion, and nothing this
 * worker knows of the form reads those chips, so the save could not be held to what was approved.
 */
const NO_TITLES =
  "leave titles out: LinkedIn puts its own suggestion for each role on the form, which cannot be read back before Save, so let the person add the roles in LinkedIn's app";

/** Turning it on says who sees it; turning it off takes nothing else, and is refused by its handler. */
export const openToWorkAsk = asked(
  Schema.Struct({
    account,
    open: Schema.Boolean,
    titles: optionalKey(
      Schema.Array(Schema.NonEmptyString).annotate({
        description:
          "Refused: LinkedIn's form cannot be read for the roles it took, so the person adds them in LinkedIn's app",
      })
    ),
    visibility: optionalKey(
      Visibility.annotate({
        description:
          "recruiters_only: only recruiters see it; all_members: the green frame everyone sees. Needed to turn it on",
      })
    ),
  }),
  (input) =>
    approvalLine(
      input.open && input.visibility !== undefined
        ? line`Turn Open to work on on the LinkedIn profile, seen by ${own(SEEN[input.visibility])}, with the roles its form already has`
        : line`Turn Open to work off on the LinkedIn profile (refused: the person turns it off in LinkedIn's app)`,
      { account: input.account }
    ),
  ({ open, titles, visibility }) => {
    if (titles !== undefined) {
      return NO_TITLES;
    }
    if (open) {
      return visibility === undefined
        ? "say who may see it (visibility) to turn Open to work on"
        : undefined;
    }
    return visibility === undefined
      ? undefined
      : "turning Open to work off takes no visibility";
  }
);

const featuring = (item: FeaturedItem): Said => {
  if (item.kind === "post") {
    return line`Feature the post ${bare(item.post)} on the LinkedIn profile${SEEN_BY}`;
  }
  if (item.kind === "media") {
    return line`Feature the uploaded file ${text(item.name)} on the LinkedIn profile (refused: the person uploads it in LinkedIn's app)`;
  }
  return line`Feature the link ${cutAddress(item.url)} on the LinkedIn profile${SEEN_BY}${parts(
    own(", with "),
    [
      ...part(item.title, (v) => line`title ${text(v)}`),
      ...part(item.description, (v) => line`description ${text(v)}`),
    ]
  )}`;
};

export const addFeaturedAsk = asked(
  Schema.Struct({ account, audience, item: FeaturedItem }),
  (input) => approvalLine(featuring(input.item), { account: input.account }),
  undefined,
  TOO_MUCH
);
