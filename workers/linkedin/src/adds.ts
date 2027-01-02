// Adding a role or a school through LinkedIn's form. The form has a switch that tells the person's
// network of the new entry: the call says whether it is on (`share_with_network`), the steps set
// it, and the preview right before Save reads it live, as who is told, so the save goes on only
// if it stands as the person approved. Each save asks for the person's approval first.
import { addRoleAsk, addSchoolAsk } from "./asks.ts";
import { change } from "./change-kinds.ts";

const SHARES =
  "The form's share switch is set as share_with_network says and read right before Save: who is told is what the person approves.";

export const {
  describe: describeAddExperience,
  preview: previewAddExperience,
  save: addExperience,
} = change(
  "experience::add",
  "Add a job to your profile",
  `Adds a role to the experience on the person's LinkedIn profile. ${SHARES}`,
  addRoleAsk
);

export const {
  describe: describeAddEducation,
  preview: previewAddEducation,
  save: addEducation,
} = change(
  "education::add",
  "Add a school to your profile",
  `Adds a school to the education on the person's LinkedIn profile. ${SHARES}`,
  addSchoolAsk
);
