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
import { takesOnly } from "person-approval/line";

import { addEducation, addExperience } from "./adds.ts";
import { NeedsAnotherRoute } from "./another-route.ts";
import {
  account,
  audience,
  change,
  editOf,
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
import {
  educationFields,
  EntryId,
  experienceFields,
  FeaturedItem,
  Profile,
  Section,
  Visibility,
} from "./shapes.ts";

export { NeedsPersonApproval } from "person-approval/contract";
export {
  addEducation,
  addExperience,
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
          "Only these lists, each a page of its own at the person's pace; all when left out. The top of the profile (name, headline, about, open to work) is always read",
      })
    ),
  }),
  output: Profile,
  readOnly: true,
});

export const { preview: previewSetHeadline, save: setHeadline } = change(
  "set-headline",
  "Sets the headline under the person's name on their LinkedIn profile.",
  {
    headline: Schema.String.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(220)
    ),
  }
);

export const { preview: previewSetAbout, save: setAbout } = change(
  "set-about",
  "Sets the About section of the person's LinkedIn profile to the given text.",
  {
    about: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2600)),
  }
);

/** An entry's name as linkedin::profile::get shows it, which its form must show for a removal. */
const named = (what: string) =>
  Schema.NonEmptyString.annotate({
    description: `The ${what} as linkedin::profile::get shows it beside the id; the entry's form must show exactly this right before Delete, or NotAsAgreed and nothing is removed`,
  });

export const { preview: previewEditExperience, save: editExperience } = editOf(
  "experience::edit",
  "Changes the given fields of one role in the experience on the person's LinkedIn profile; the rest stay. LinkedIn's form reads the employment type, the location type and an end of present back in words other than the call's, so they change only beside a field it reads back as given.",
  experienceFields,
  (role) =>
    [
      role.title,
      role.company,
      role.description,
      role.location,
      role.start,
    ].some((field) => field !== undefined) ||
    (role.end !== undefined && role.end !== "present"),
  "name at least one of title, company, description, location, start or an end date: LinkedIn's form reads the employment type, the location type and an end of present back in words other than the call's"
);

export const { preview: previewRemoveExperience, save: removeExperience } =
  change(
    "experience::remove",
    "Removes one role from the experience on the person's LinkedIn profile.",
    { id: EntryId, title: named("role's title") }
  );

export const { preview: previewEditEducation, save: editEducation } = editOf(
  "education::edit",
  "Changes the given fields of one school in the education on the person's LinkedIn profile; the rest stay.",
  educationFields,
  (school) =>
    Object.entries(school).some(
      ([name, field]) => name in educationFields && field !== undefined
    ),
  `name at least one of ${Object.keys(educationFields).join(", ")} to change`
);

export const { preview: previewRemoveEducation, save: removeEducation } =
  change(
    "education::remove",
    "Removes one school from the education on the person's LinkedIn profile.",
    { id: EntryId, school: named("school") }
  );

export const { preview: previewAddSkill, save: addSkill } = change(
  "skills::add",
  "Adds a skill to the person's LinkedIn profile, taking LinkedIn's first suggestion for the name only when it reads exactly as given.",
  { name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(80)) }
);

export const { preview: previewRemoveSkill, save: removeSkill } = change(
  "skills::remove",
  "Removes one skill from the person's LinkedIn profile.",
  { id: EntryId, name: named("skill") }
);

const openToWorkFields = {
  open: Schema.Boolean,
  titles: Schema.optionalKey(
    Schema.Array(Schema.NonEmptyString).check(Schema.isMaxLength(5)).annotate({
      description:
        "Roles to add to those sought; LinkedIn's first suggestion for each is taken, and the form shows them as chips that are not read back",
    })
  ),
  visibility: Schema.optionalKey(
    Visibility.annotate({
      description:
        "recruiters_only: only recruiters see it; all_members: the green frame everyone sees. Needed to turn it on",
    })
  ),
};

/** Turning it on says who sees it; turning it off takes nothing else. */
const openToWorkAsked = Schema.makeFilter(
  (input: {
    readonly open: boolean;
    readonly titles?: readonly string[];
    readonly visibility?: Visibility;
  }) => {
    if (input.open) {
      return input.visibility === undefined
        ? "say who may see it (visibility) to turn Open to work on"
        : true;
    }
    return input.visibility === undefined && input.titles === undefined
      ? true
      : "turning Open to work off takes neither visibility nor titles";
  }
);

const OPEN_TO_WORK = profileId("open-to-work::set");
const OPEN_TO_WORK_SAYS =
  "Turns Open to work on on the person's LinkedIn profile, with who can see it (the form's choice, read right before Save) and the roles sought. Turning it off is refused with NeedsAnotherRoute, asking no approval: LinkedIn's form shows nothing that reads as the call's own words when it deletes Open to work, so web-sessions has nothing to hold the save to.";
const openToWorkInput = takesOnly(
  Schema.Struct({ account, ...openToWorkFields })
).check(openToWorkAsked);

export const previewSetOpenToWork = defineFunction({
  ...previewing(OPEN_TO_WORK, OPEN_TO_WORK_SAYS),
  error: Schema.Union([...failures, NeedsAnotherRoute]),
  input: openToWorkInput,
});

export const setOpenToWork = defineFunction({
  ...saving(OPEN_TO_WORK),
  description: OPEN_TO_WORK_SAYS,
  error: Schema.Union([...failures, NeedsPersonApproval, NeedsAnotherRoute]),
  input: openToWorkInput,
});

const ADD_FEATURED = profileId("featured::add");
const ADD_FEATURED_SAYS =
  "Adds a link, or one of the person's own posts, to the Featured section of their LinkedIn profile. An uploaded file is refused with NeedsAnotherRoute, asking no approval: web-sessions has no step that uploads a file.";

const featuredInput = takesOnly(
  Schema.Struct({ account, audience, item: FeaturedItem })
);

export const previewAddFeatured = defineFunction({
  ...previewing(ADD_FEATURED, ADD_FEATURED_SAYS),
  error: Schema.Union([...failures, NeedsAnotherRoute]),
  input: featuredInput,
});

export const addFeatured = defineFunction({
  ...saving(ADD_FEATURED),
  description: ADD_FEATURED_SAYS,
  error: Schema.Union([...failures, NeedsPersonApproval, NeedsAnotherRoute]),
  input: featuredInput,
});

export const { preview: previewRemoveFeatured, save: removeFeatured } = change(
  "featured::remove",
  "Removes one item from the Featured section of the person's LinkedIn profile.",
  { id: EntryId, title: named("featured item's title") }
);

// What the person approving a change reads: approval-gate calls these. They change nothing.
export const describeSetHeadline = describeContract(setHeadline);
export const describeSetAbout = describeContract(setAbout);
export const describeAddExperience = describeContract(addExperience);
export const describeEditExperience = describeContract(editExperience);
export const describeRemoveExperience = describeContract(removeExperience);
export const describeAddEducation = describeContract(addEducation);
export const describeEditEducation = describeContract(editEducation);
export const describeRemoveEducation = describeContract(removeEducation);
export const describeAddSkill = describeContract(addSkill);
export const describeRemoveSkill = describeContract(removeSkill);
export const describeSetOpenToWork = describeContract(setOpenToWork);
export const describeAddFeatured = describeContract(addFeatured);
export const describeRemoveFeatured = describeContract(removeFeatured);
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
