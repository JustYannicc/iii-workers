// Every function the worker serves, once: the worker and its tests serve this.
import { Layer } from "effect";
import { serve } from "iii-effect";

import {
  addEducationLive,
  addExperienceLive,
  addFeaturedLive,
  addSkillLive,
  editEducationLive,
  editExperienceLive,
  previewAddEducationLive,
  previewAddExperienceLive,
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
import { refusals } from "./refusals.ts";

/** Everything the worker serves. */
export const functions = Layer.mergeAll(
  describes,
  refusals,
  serve(
    getProfileLive,
    previewSetHeadlineLive,
    setHeadlineLive,
    previewSetAboutLive,
    setAboutLive,
    previewAddExperienceLive,
    addExperienceLive,
    previewEditExperienceLive,
    editExperienceLive,
    previewRemoveExperienceLive,
    removeExperienceLive,
    previewAddEducationLive,
    addEducationLive,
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
