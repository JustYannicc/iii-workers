// The writes no backend carries yet, refused before anybody is asked: a person who says yes to one
// would only see it fail. Their code is kept in writes-ahead.ts.
import { implement } from "iii-effect";
import { refusing } from "person-approval";

import {
  callsStart,
  chatsAdmins,
  chatsCreate,
  chatsLeave,
  chatsMembers,
  chatsStart,
  chatsUpdate,
  forward,
  locationsShare,
  peopleBlock,
  pin,
  pollsCreate,
  profileUpdate,
  report,
  storiesPost,
  typing,
} from "./contracts.ts";
import { NeedsAnotherRoute, notCarriedBy } from "./model.ts";

/** The refusal of a write, named by what its function is called after `messages::`. */
const inTheApp =
  (operation: string) =>
  ({ network }: { readonly network: string }) =>
    new NeedsAnotherRoute({ operation, reason: notCarriedBy(network) });

export const membersRefused = implement(
  chatsMembers,
  refusing(chatsMembers, inTheApp("chats::members"))
);
export const adminsRefused = implement(
  chatsAdmins,
  refusing(chatsAdmins, inTheApp("chats::admins"))
);
export const pollRefused = implement(
  pollsCreate,
  refusing(pollsCreate, inTheApp("polls::create"))
);
export const callRefused = implement(
  callsStart,
  refusing(callsStart, inTheApp("calls::start"))
);
export const locationRefused = implement(
  locationsShare,
  refusing(locationsShare, inTheApp("locations::share"))
);
export const reportRefused = implement(
  report,
  refusing(report, inTheApp("report"))
);
export const forwardRefused = implement(
  forward,
  refusing(forward, inTheApp("forward"))
);
export const startRefused = implement(
  chatsStart,
  refusing(chatsStart, inTheApp("chats::start"))
);
export const createRefused = implement(
  chatsCreate,
  refusing(chatsCreate, inTheApp("chats::create"))
);
export const storyRefused = implement(
  storiesPost,
  refusing(storiesPost, inTheApp("stories::post"))
);
export const leaveRefused = implement(
  chatsLeave,
  refusing(chatsLeave, inTheApp("chats::leave"))
);
export const pinRefused = implement(pin, refusing(pin, inTheApp("pin")));
export const blockRefused = implement(
  peopleBlock,
  refusing(peopleBlock, inTheApp("people::block"))
);
export const profileRefused = implement(
  profileUpdate,
  refusing(profileUpdate, inTheApp("profile::update"))
);
export const updateRefused = implement(
  chatsUpdate,
  refusing(chatsUpdate, inTheApp("chats::update"))
);
export const typingRefused = implement(
  typing,
  refusing(typing, inTheApp("typing"))
);

export const notCarried = [
  membersRefused,
  adminsRefused,
  pollRefused,
  callRefused,
  locationRefused,
  reportRefused,
  forwardRefused,
  startRefused,
  createRefused,
  storyRefused,
  leaveRefused,
  pinRefused,
  blockRefused,
  profileRefused,
  updateRefused,
  typingRefused,
] as const;
