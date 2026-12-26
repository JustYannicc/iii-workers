// What the person approving a call reads in approval-gate: one line per held call, built from the
// call's input only (no page is opened to write it). A change's line is the one its input is held to
// (asks.ts): what changes, who sees it, on which account. An entry changed by id is named by its id,
// which linkedin::profile::get showed beside the entry, and one removed by its name too. For what the
// worker refuses to send, it says what the call would send, as which account, and to whom.
import { serve } from "iii-effect";
import { implementDescription } from "person-approval";

import {
  aboutAsk,
  addFeaturedAsk,
  addRoleAsk,
  addSchoolAsk,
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
  describeAddReaction,
  describeApplyJob,
  describeCreateComment,
  describeCreatePost,
  describeEndorse,
  describeFollowMember,
  describeGetPerson,
  describeInviteConnection,
  describeSendMessage,
  describeSetPhoto,
  describeAddEducation,
  describeAddExperience,
  describeAddFeatured,
  describeAddSkill,
  describeEditEducation,
  describeEditExperience,
  describeRemoveEducation,
  describeRemoveExperience,
  describeRemoveFeatured,
  describeRemoveSkill,
  describeSetAbout,
  describeSetHeadline,
  describeSetOpenToWork,
} from "./contracts.ts";
import { quoted } from "./words.ts";

/** What every call's input carries besides the change itself. */
interface Call {
  readonly account?: string;
}

/** The line for a send: as which account, and what it would send. */
const as = ({ account }: Call, what: string) =>
  `As ${account === undefined ? "the default LinkedIn account" : `LinkedIn account ${quoted(account)}`}: ${what}`;

export const describes = serve(
  implementDescription(describeSetHeadline, headlineAsk.line),
  implementDescription(describeSetAbout, aboutAsk.line),
  implementDescription(describeAddExperience, addRoleAsk.line),
  implementDescription(describeEditExperience, editRoleAsk.line),
  implementDescription(describeRemoveExperience, removeRoleAsk.line),
  implementDescription(describeAddEducation, addSchoolAsk.line),
  implementDescription(describeEditEducation, editSchoolAsk.line),
  implementDescription(describeRemoveEducation, removeSchoolAsk.line),
  implementDescription(describeAddSkill, addSkillAsk.line),
  implementDescription(describeRemoveSkill, removeSkillAsk.line),
  implementDescription(describeSetOpenToWork, openToWorkAsk.line),
  implementDescription(describeAddFeatured, addFeaturedAsk.line),
  implementDescription(describeRemoveFeatured, removeFeaturedAsk.line),
  implementDescription(describeSendMessage, (input) =>
    as(input, `send ${quoted(input.to)} the message ${quoted(input.text)}`)
  ),
  implementDescription(describeInviteConnection, (input) =>
    as(
      input,
      `send a connection request to ${input.profile}${input.note === undefined ? "" : ` with the note ${quoted(input.note)}`}`
    )
  ),
  implementDescription(describeCreatePost, (input) =>
    as(input, `post ${quoted(input.text)} on the feed`)
  ),
  implementDescription(describeCreateComment, (input) =>
    as(input, `comment ${quoted(input.text)} on the post ${input.post}`)
  ),
  implementDescription(describeAddReaction, (input) =>
    as(input, `react to the post ${input.post}`)
  ),
  implementDescription(describeEndorse, (input) =>
    as(input, `endorse ${input.profile} for ${quoted(input.skill)}`)
  ),
  implementDescription(describeGetPerson, (input) =>
    as(
      input,
      `view the profile ${input.profile}, which shows in that member's "Who viewed your profile"`
    )
  ),
  implementDescription(describeFollowMember, (input) =>
    as(input, `follow ${input.profile}`)
  ),
  implementDescription(describeApplyJob, (input) =>
    as(
      input,
      `apply to the job ${input.job}, sending the person's details to the employer`
    )
  ),
  implementDescription(describeSetPhoto, (input) =>
    as(input, `set the profile's ${input.which} to ${quoted(input.image)}`)
  )
);
