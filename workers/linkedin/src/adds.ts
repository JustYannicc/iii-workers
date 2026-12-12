// Adding a role or a school. LinkedIn's form has a switch that tells the person's network, whose
// live state web-sessions cannot read, so the adds are declared as the sends they would be and
// refuse (refusals.ts). The form path that would make them is kept under ids of its own, which the
// worker does not serve, held to every rule a save is (changes.ts, functionsAddingByForm).
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { describeId, NeedsPersonApproval } from "person-approval/contract";

import { NeedsAnotherRoute, SHARE_UNVERIFIED } from "./another-route.ts";
import {
  account,
  failures,
  optional,
  previewing,
  profileId,
  saving,
} from "./change-kinds.ts";
import type { Plain } from "./change-kinds.ts";
import {
  Approved,
  educationFields,
  experienceFields,
  ShareWithNetwork,
} from "./shapes.ts";

const roleAdded = {
  ...optional(experienceFields),
  company: experienceFields.company,
  end: experienceFields.end,
  share_with_network: Schema.optionalKey(ShareWithNetwork),
  start: experienceFields.start,
  title: experienceFields.title,
};

const schoolAdded = {
  ...optional(educationFields),
  school: educationFields.school,
  share_with_network: Schema.optionalKey(ShareWithNetwork),
};

const ADD_EXPERIENCE = profileId("experience::add");
const ADD_EDUCATION = profileId("education::add");

/** An add as the write it would be, refused before anything with the route that makes it. */
const addRefused = <Fields extends Plain>(
  id: string,
  description: string,
  fields: Fields
) =>
  defineFunction({
    ...saving(id),
    description: `${description} Refused with NeedsAnotherRoute, opening no page and asking no approval: ${SHARE_UNVERIFIED.reason}; the person adds it in LinkedIn's own app.`,
    error: Schema.Union([...failures, NeedsPersonApproval, NeedsAnotherRoute]),
    input: Schema.Struct({
      account,
      approved: Schema.optionalKey(Approved),
      ...fields,
    }),
    refuses: SHARE_UNVERIFIED.reason,
  });

export const addExperience = addRefused(
  ADD_EXPERIENCE,
  "Adds a role to the experience on the person's LinkedIn profile.",
  roleAdded
);

export const addEducation = addRefused(
  ADD_EDUCATION,
  "Adds a school to the education on the person's LinkedIn profile.",
  schoolAdded
);

/**
 * Adding a role or a school through LinkedIn's form, setting its share switch as asked: the path
 * the worker refuses, since the switch's live state cannot be read. Kept, and held to every rule a
 * save is, under ids of their own that the worker does not serve (`functionsAddingByForm` serves
 * them, for the tests); the person reads the add's own describe line.
 */
const byForm = <Fields extends Plain>(
  id: string,
  description: string,
  fields: Fields
) => ({
  preview: defineFunction({
    ...previewing(`${id}-by-form`, description),
    input: Schema.Struct({ account, ...fields }),
    internal: true,
  }),
  save: defineFunction({
    ...saving(`${id}-by-form`),
    approvalDescribe: describeId({ id }),
    description: `${description} Through LinkedIn's form, whose share switch cannot be verified; not served.`,
    input: Schema.Struct({ account, approved: Approved, ...fields }),
    internal: true,
  }),
});

export const {
  preview: previewAddExperienceByForm,
  save: addExperienceByForm,
} = byForm(
  ADD_EXPERIENCE,
  "Adds a role to the experience on the person's LinkedIn profile.",
  roleAdded
);

export const { preview: previewAddEducationByForm, save: addEducationByForm } =
  byForm(
    ADD_EDUCATION,
    "Adds a school to the education on the person's LinkedIn profile.",
    schoolAdded
  );
