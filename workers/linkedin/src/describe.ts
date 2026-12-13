// What the person approving a call reads in approval-gate: one line per held call, built from the
// call's input only (no page is opened to write it). For a change it says on which account it
// saves, what changes, and who sees it: the audience the call states, the network told or not
// for a new entry, Open to work's choice. An entry changed by id is named by its id, which
// linkedin::profile::get showed beside the entry, and one removed by its name too. For what the
// worker refuses to send, it says what the call would send, as which account, and to whom.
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
  removeEducation,
  removeExperience,
  removeFeatured,
  removeSkill,
  setOpenToWork,
} from "./contracts.ts";
import {
  roleChanges,
  roleDetails,
  schoolChanges,
  schoolDetails,
} from "./entries.ts";
import { listed, quoted, said, SEEN, seenBy, sharing, when } from "./words.ts";

/** What every call's input carries besides the change itself. */
interface Call {
  readonly account?: string;
}

/** The line: on which account it saves, and what. */
const line = ({ account }: Call, what: string) =>
  `Save on the LinkedIn profile of ${account === undefined ? "the default account" : `account ${quoted(account)}`}: ${what}`;

/** The line for a send: as which account, and what it would send. */
const as = ({ account }: Call, what: string) =>
  `As ${account === undefined ? "the default LinkedIn account" : `LinkedIn account ${quoted(account)}`}: ${what}`;

/** A removal: the entry by its name and id, and who sees it go. */
const removing =
  <I extends Call & { readonly id: string; readonly audience: string }>(
    kind: string,
    nameOf: (input: I) => string
  ) =>
  (input: I) =>
    line(
      input,
      `remove the ${kind} ${quoted(nameOf(input))} (id ${input.id})${seenBy(input.audience)}`
    );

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
    return line(
      input,
      "turn Open to work off (refused: the person turns it off in LinkedIn's app)"
    );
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
    return line(
      input,
      `feature the post ${item.post}${seenBy(input.audience)}`
    );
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
    `feature the link ${item.url}${extra.length === 0 ? "" : `, with ${listed(extra)}`}${seenBy(input.audience)}`
  );
};

export const describes = serve(
  implementDescription(describeSetHeadline, (input) =>
    line(
      input,
      `set the headline to ${quoted(input.headline)}${seenBy(input.audience)}`
    )
  ),
  implementDescription(describeSetAbout, (input) =>
    line(
      input,
      `set the About section to ${quoted(input.about)}${seenBy(input.audience)}`
    )
  ),
  implementDescription(describeAddExperience, role),
  implementDescription(
    describeEditExperience,
    (input: typeof editExperience.input.Type) =>
      line(
        input,
        `change the role with id ${input.id}: ${listed(roleChanges(input))}${seenBy(input.audience)}`
      )
  ),
  implementDescription(
    describeRemoveExperience,
    removing("role", (input: typeof removeExperience.input.Type) => input.title)
  ),
  implementDescription(describeAddEducation, school),
  implementDescription(
    describeEditEducation,
    (input: typeof editEducation.input.Type) =>
      line(
        input,
        `change the education with id ${input.id}: ${listed(schoolChanges(input))}${seenBy(input.audience)}`
      )
  ),
  implementDescription(
    describeRemoveEducation,
    removing(
      "education",
      (input: typeof removeEducation.input.Type) => input.school
    )
  ),
  implementDescription(describeAddSkill, (input) =>
    line(input, `add the skill ${quoted(input.name)}${seenBy(input.audience)}`)
  ),
  implementDescription(
    describeRemoveSkill,
    removing("skill", (input: typeof removeSkill.input.Type) => input.name)
  ),
  implementDescription(describeSetOpenToWork, openToWork),
  implementDescription(describeAddFeatured, featured),
  implementDescription(
    describeRemoveFeatured,
    removing(
      "featured item",
      (input: typeof removeFeatured.input.Type) => input.title
    )
  ),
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
