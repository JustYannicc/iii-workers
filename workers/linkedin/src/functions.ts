// Every function the worker serves, once: the worker and its tests serve this. Adding a role or a
// school is refused (refusals.ts); functionsAddingByForm also serves the form path, under ids of
// its own, for the tests that prove that path on its own.
import { Layer } from "effect";
import { serve } from "iii-effect";

import {
  addEducationByFormLive,
  addExperienceByFormLive,
  previewAddEducationByFormLive,
  previewAddExperienceByFormLive,
} from "./by-form.ts";
import {
  addFeaturedLive,
  addSkillLive,
  editEducationLive,
  editExperienceLive,
  previewAddFeaturedLive,
  previewAddSkillLive,
  previewEditEducationLive,
  previewEditExperienceLive,
  previewRemoveEducationLive,
  previewRemoveExperienceLive,
  previewRemoveFeaturedLive,
  previewRemoveSkillLive,
  previewSetAboutLive,
  previewSetHeadlineLive,
  previewSetOpenToWorkLive,
  removeEducationLive,
  removeExperienceLive,
  removeFeaturedLive,
  removeSkillLive,
  setAboutLive,
  setHeadlineLive,
  setOpenToWorkLive,
} from "./changes.ts";
import { describes } from "./describe.ts";
import { getProfileLive } from "./profile.ts";
import { addsRefused, refusals } from "./refusals.ts";

/** Everything the worker serves. */
export const functions = Layer.mergeAll(
  describes,
  refusals,
  addsRefused,
  serve(
    getProfileLive,
    previewSetHeadlineLive,
    setHeadlineLive,
    previewSetAboutLive,
    setAboutLive,
    previewEditExperienceLive,
    editExperienceLive,
    previewRemoveExperienceLive,
    removeExperienceLive,
    previewEditEducationLive,
    editEducationLive,
    previewRemoveEducationLive,
    removeEducationLive,
    previewAddSkillLive,
    addSkillLive,
    previewRemoveSkillLive,
    removeSkillLive,
    previewSetOpenToWorkLive,
    setOpenToWorkLive,
    previewAddFeaturedLive,
    addFeaturedLive,
    previewRemoveFeaturedLive,
    removeFeaturedLive
  )
);

/** The same, with the form path for adding a role or a school served beside the refusals. */
export const functionsAddingByForm = Layer.merge(
  functions,
  serve(
    previewAddExperienceByFormLive,
    addExperienceByFormLive,
    previewAddEducationByFormLive,
    addEducationByFormLive
  )
);
