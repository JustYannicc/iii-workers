// What the person approving a call reads in approval-gate: one line per held call, built from the
// call's input only (no page is opened to write it). For a change it says whether the call saves
// or only previews, on which account, and what changes; an entry changed or removed by id is named
// by its id, which linkedin::profile::get showed beside the entry. For what the worker refuses to
// send, it says what the call would send, as which account, and to whom.
import { serve } from "iii-effect";
import { implementDescription } from "person-approval";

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
import type {
  addEducation,
  addExperience,
  addFeatured,
  editEducation,
  editExperience,
  setOpenToWork,
} from "./contracts.ts";
import {
  roleChanges,
  roleDetails,
  schoolChanges,
  schoolDetails,
} from "./entries.ts";
import { listed, quoted, said, SEEN, sharing, when } from "./words.ts";

/** What every change's input carries besides the change itself. */
interface Call {
  readonly account?: string;
  readonly approved?: unknown;
}

/** The line: whether it saves, on which account, and what. */
const line = ({ account, approved }: Call, what: string) =>
  `${approved === undefined ? "Preview, saving nothing," : "Save"} on the LinkedIn profile of ${account === undefined ? "the default account" : `account ${quoted(account)}`}: ${what}`;

/** The line for a send: as which account, and what it would send. */
const as = ({ account }: Call, what: string) =>
  `As ${account === undefined ? "the default LinkedIn account" : `LinkedIn account ${quoted(account)}`}: ${what}`;

const byId = (kind: string) => (input: Call & { readonly id: string }) =>
  line(input, `remove the ${kind} with id ${input.id}`);

const role = (input: typeof addExperience.input.Type) => {
  const details = roleDetails(input);
  return line(
    input,
    `add the role ${quoted(input.title)} at ${quoted(input.company)}${details.length === 0 ? "" : `, with ${listed(details)}`}, ${sharing(input.share_with_network)}`
  );
};

const school = (input: typeof addEducation.input.Type) => {
  const rest = [
    ...schoolDetails(input),
    ...said(input.start, (v) => `start ${when(v)}`),
  ];
  return line(
    input,
    `add the school ${quoted(input.school)}${rest.length === 0 ? "" : `, with ${listed(rest)}`}, ${sharing(input.share_with_network)}`
  );
};

const openToWork = (input: typeof setOpenToWork.input.Type) => {
  if (!input.open) {
    return line(input, "turn Open to work off");
  }
  const titles = input.titles ?? [];
  const seen =
    input.visibility === undefined ? "" : `, seen by ${SEEN[input.visibility]}`;
  return line(
    input,
    `turn Open to work on${seen}${titles.length === 0 ? "" : `, adding the roles ${listed(titles.map(quoted))}`}`
  );
};

const featured = (input: typeof addFeatured.input.Type) => {
  const { item } = input;
  if (item.kind === "post") {
    return line(input, `feature the post ${item.post}`);
  }
  if (item.kind === "media") {
    return line(input, `feature the uploaded file ${quoted(item.name)}`);
  }
  const extra = [
    ...said(item.description, (v) => `description ${quoted(v)}`),
    ...said(item.title, (v) => `title ${quoted(v)}`),
  ];
  return line(
    input,
    `feature the link ${item.url}${extra.length === 0 ? "" : `, with ${listed(extra)}`}`
  );
};

export const describes = serve(
  implementDescription(describeSetHeadline, (input) =>
    line(input, `set the headline to ${quoted(input.headline)}`)
  ),
  implementDescription(describeSetAbout, (input) =>
    line(input, `set the About section to ${quoted(input.about)}`)
  ),
  implementDescription(describeAddExperience, role),
  implementDescription(
    describeEditExperience,
    (input: typeof editExperience.input.Type) =>
      line(
        input,
        `change the role with id ${input.id}: ${listed(roleChanges(input))}`
      )
  ),
  implementDescription(describeRemoveExperience, byId("role")),
  implementDescription(describeAddEducation, school),
  implementDescription(
    describeEditEducation,
    (input: typeof editEducation.input.Type) =>
      line(
        input,
        `change the education with id ${input.id}: ${listed(schoolChanges(input))}`
      )
  ),
  implementDescription(describeRemoveEducation, byId("education")),
  implementDescription(describeAddSkill, (input) =>
    line(input, `add the skill ${quoted(input.name)}`)
  ),
  implementDescription(describeRemoveSkill, byId("skill")),
  implementDescription(describeSetOpenToWork, openToWork),
  implementDescription(describeAddFeatured, featured),
  implementDescription(describeRemoveFeatured, byId("featured item")),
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
