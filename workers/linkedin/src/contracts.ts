// What the worker offers: a person's own LinkedIn profile, read and changed through their own
// signed-in web session (web-sessions). Every change is two functions with the same input: its
// preview (`<change>::preview`) fills in LinkedIn's form, returns the change in words and what the
// form shows right before Save, and saves nothing; the change itself asks for the person's
// approval of exactly that call in approval-gate before it does anything, used once
// (person-approval), then saves it only if the form shows exactly what the person approved.
// Other workers import this file (`import { setHeadline } from "linkedin/contracts"`).
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  NeedsPersonApproval,
} from "person-approval/contract";

import { NeedsAnotherRoute } from "./another-route.ts";
import {
  aboutAsk,
  account,
  addFeaturedAsk,
  addSkillAsk,
  editRoleAsk,
  editSchoolAsk,
  headlineAsk,
  openToWorkAsk,
  removeFeaturedAsk,
  removeRoleAsk,
  removeSchoolAsk,
  removeSkillAsk,
} from "./asks.ts";
import {
  change,
  Errors,
  failures,
  previewing,
  profileId,
  saving,
} from "./change-kinds.ts";
import { guardOf } from "./guard.ts";
import {
  addReaction,
  applyJob,
  createComment,
  createPost,
  endorse,
  followMember,
  getPerson,
  inviteConnection,
  sendMessage,
  setPhoto,
} from "./routes.ts";
import { Profile, Section } from "./shapes.ts";

export { NeedsPersonApproval } from "person-approval/contract";
export {
  addEducation,
  addExperience,
  describeAddEducation,
  describeAddExperience,
  previewAddEducation,
  previewAddExperience,
} from "./adds.ts";
export { NeedsAnotherRoute } from "./another-route.ts";
export { NotPossible } from "./not-possible.ts";
export {
  addReaction,
  applyJob,
  changeAccount,
  createComment,
  createPost,
  endorse,
  followMember,
  getPerson,
  inviteConnection,
  readFeed,
  searchJobs,
  sendMessage,
  setPhoto,
} from "./routes.ts";
export {
  MaybeDone,
  NeedsPerson,
  NotAllowed,
  NotAsAgreed,
  PageChanged,
  SiteUnavailable,
  TooFast,
  UnexpectedPage,
} from "web-sessions/site";
export type {
  EmploymentType,
  End,
  FeaturedItem,
  LocationType,
  Section,
  YearMaybeMonth,
  YearMonth,
} from "./shapes.ts";

export const getProfile = defineFunction({
  title: "Read your profile",
  description:
    "Reads the person's own LinkedIn profile: headline, about, open to work, experience, education, skills and featured, with the ids edits take.",
  error: Errors,
  guard: guardOf("read"),
  id: "linkedin::profile::get",
  input: Schema.Struct({
    account,
    sections: Schema.optionalKey(
      Schema.Array(Section).annotate({
        description:
          "Only these lists, each a page of its own at the person's pace; all when left out. The top of the profile (name, headline, about, open to work) is always looked at",
      })
    ),
  }),
  output: Profile,
  readOnly: true,
});

export const {
  describe: describeSetHeadline,
  preview: previewSetHeadline,
  save: setHeadline,
} = change(
  "set-headline",
  "Set your headline",
  "Sets the headline under the person's name on their LinkedIn profile.",
  headlineAsk
);

export const {
  describe: describeSetAbout,
  preview: previewSetAbout,
  save: setAbout,
} = change(
  "set-about",
  "Set your About text",
  "Sets the About section of the person's LinkedIn profile to the given text.",
  aboutAsk
);

export const {
  describe: describeEditExperience,
  preview: previewEditExperience,
  save: editExperience,
} = change(
  "experience::edit",
  "Change a job in your profile",
  "Changes the given fields of one role in the experience on the person's LinkedIn profile; the rest stay. LinkedIn's form reads the employment type, the location type and an end of present back in words other than the call's, so they change only beside a field it reads back as given.",
  editRoleAsk
);

export const {
  describe: describeRemoveExperience,
  preview: previewRemoveExperience,
  save: removeExperience,
} = change(
  "experience::remove",
  "Remove a job from your profile",
  "Removes one role from the experience on the person's LinkedIn profile.",
  removeRoleAsk
);

export const {
  describe: describeEditEducation,
  preview: previewEditEducation,
  save: editEducation,
} = change(
  "education::edit",
  "Edit a school in your profile",
  "Changes the given fields of one school in the education on the person's LinkedIn profile; the rest stay.",
  editSchoolAsk
);

export const {
  describe: describeRemoveEducation,
  preview: previewRemoveEducation,
  save: removeEducation,
} = change(
  "education::remove",
  "Remove a school you listed",
  "Removes one school from the education on the person's LinkedIn profile.",
  removeSchoolAsk
);

export const {
  describe: describeAddSkill,
  preview: previewAddSkill,
  save: addSkill,
} = change(
  "skills::add",
  "Add a skill",
  "Adds a skill to the person's LinkedIn profile, taking LinkedIn's first suggestion for the name only when it reads exactly as given.",
  addSkillAsk
);

export const {
  describe: describeRemoveSkill,
  preview: previewRemoveSkill,
  save: removeSkill,
} = change(
  "skills::remove",
  "Remove a skill",
  "Removes one skill from the person's LinkedIn profile.",
  removeSkillAsk
);

const OPEN_TO_WORK = profileId("open-to-work::set");
const OPEN_TO_WORK_TITLE = "Set Open to work";
const OPEN_TO_WORK_SAYS =
  "Turns Open to work on on the person's LinkedIn profile, with who can see it (the form's choice, read right before Save). It takes no roles: LinkedIn puts its own suggestion for each on the form, which cannot be read back, so the person adds them in LinkedIn's app. Turning it off is refused with NeedsAnotherRoute, asking no approval: LinkedIn's form shows nothing that reads as the call's own words when it deletes Open to work, so web-sessions has nothing to hold the save to.";

export const previewSetOpenToWork = defineFunction({
  ...previewing(OPEN_TO_WORK, OPEN_TO_WORK_TITLE, OPEN_TO_WORK_SAYS),
  error: Schema.Union([...failures, NeedsAnotherRoute]),
  input: openToWorkAsk.input,
});

export const setOpenToWork = defineFunction({
  ...saving(OPEN_TO_WORK, OPEN_TO_WORK_TITLE),
  description: OPEN_TO_WORK_SAYS,
  error: Schema.Union([...failures, NeedsPersonApproval, NeedsAnotherRoute]),
  input: openToWorkAsk.input,
});

const ADD_FEATURED = profileId("featured::add");
const ADD_FEATURED_TITLE = "Feature a link or post";
const ADD_FEATURED_SAYS =
  "Adds a link, or one of the person's own posts, to the Featured section of their LinkedIn profile. An uploaded file is refused with NeedsAnotherRoute, asking no approval: web-sessions has no step that uploads a file.";

export const previewAddFeatured = defineFunction({
  ...previewing(ADD_FEATURED, ADD_FEATURED_TITLE, ADD_FEATURED_SAYS),
  error: Schema.Union([...failures, NeedsAnotherRoute]),
  input: addFeaturedAsk.input,
});

export const addFeatured = defineFunction({
  ...saving(ADD_FEATURED, ADD_FEATURED_TITLE),
  description: ADD_FEATURED_SAYS,
  error: Schema.Union([...failures, NeedsPersonApproval, NeedsAnotherRoute]),
  input: addFeaturedAsk.input,
});

export const {
  describe: describeRemoveFeatured,
  preview: previewRemoveFeatured,
  save: removeFeatured,
} = change(
  "featured::remove",
  "Remove a featured item",
  "Removes one item from the Featured section of the person's LinkedIn profile.",
  removeFeaturedAsk
);

// What the person approving a change reads: approval-gate calls these. They change nothing.
export const describeSetOpenToWork = describeContract({
  ...setOpenToWork,
  input: openToWorkAsk.described,
});
export const describeAddFeatured = describeContract({
  ...addFeatured,
  input: addFeaturedAsk.described,
});
export const describeSendMessage = describeContract(sendMessage);
export const describeInviteConnection = describeContract(inviteConnection);
export const describeCreatePost = describeContract(createPost);
export const describeCreateComment = describeContract(createComment);
export const describeAddReaction = describeContract(addReaction);
export const describeEndorse = describeContract(endorse);
export const describeGetPerson = describeContract(getPerson);
export const describeFollowMember = describeContract(followMember);
export const describeApplyJob = describeContract(applyJob);
export const describeSetPhoto = describeContract(setPhoto);
