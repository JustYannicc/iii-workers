// Adding a role or a school through LinkedIn's form. The form has a switch that tells the person's
// network of the new entry: the call says whether it is on (`share_with_network`), the steps set
// it, and the preview right before Save reads it live, as who is told, so the save goes on only
// if it stands as the person approved. Each save asks for the person's approval first.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { takesOnly } from "person-approval/line";

import {
  account,
  optional,
  previewing,
  profileId,
  saving,
} from "./change-kinds.ts";
import type { Plain } from "./change-kinds.ts";
import {
  educationFields,
  experienceFields,
  ShareWithNetwork,
} from "./shapes.ts";

const roleAdded = {
  ...optional(experienceFields),
  company: experienceFields.company,
  end: experienceFields.end,
  share_with_network: ShareWithNetwork,
  start: experienceFields.start,
  title: experienceFields.title,
};

const schoolAdded = {
  ...optional(educationFields),
  school: educationFields.school,
  share_with_network: ShareWithNetwork,
};

/** An add: its preview, and its save with the same input, the share switch among it. */
const add = <Fields extends Plain>(
  id: string,
  description: string,
  fields: Fields
) => {
  const input = takesOnly(Schema.Struct({ account, ...fields }));
  const says = `${description} The form's share switch is set as share_with_network says and read right before Save: who is told is what the person approves.`;
  return {
    preview: defineFunction({ ...previewing(profileId(id), says), input }),
    save: defineFunction({
      ...saving(profileId(id)),
      description: says,
      input,
    }),
  };
};

export const { preview: previewAddExperience, save: addExperience } = add(
  "experience::add",
  "Adds a role to the experience on the person's LinkedIn profile.",
  roleAdded
);

export const { preview: previewAddEducation, save: addEducation } = add(
  "education::add",
  "Adds a school to the education on the person's LinkedIn profile.",
  schoolAdded
);
