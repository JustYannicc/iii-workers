// The failure of something a person does in LinkedIn's app that this worker does not do for them,
// naming the route that does it, and why it does not, function by function. The contracts say why
// (`refuses`) and the handlers answer it (refusals.ts), so both read it here; it needs no Node.
import { Schema } from "effect";

/** Something a person does in LinkedIn's app that this worker does not do, and the route that does. */
export class NeedsAnotherRoute extends Schema.TaggedError<NeedsAnotherRoute>()(
  "NeedsAnotherRoute",
  { reason: Schema.String, route: Schema.String }
) {
  override get message() {
    return `Not done here: ${this.reason}. It needs another route: ${this.route}.`;
  }
}

/** Why a function does not act, and the route that does. */
export interface Why {
  readonly reason: string;
  readonly route: string;
}

/** The person, in LinkedIn's own app. */
const APP = "LinkedIn's own app, by the person";

/** The person, in LinkedIn's own app or on its site. */
const APP_OR_SITE = "LinkedIn's own app or site, by the person";

/** LinkedIn's User Agreement on automated use, which this worker keeps to. */
const TERMS =
  "This worker does not automate it because LinkedIn's User Agreement forbids bots and scripts that";

/** A file upload: the person makes it in LinkedIn's app. */
export const UPLOAD = {
  reason: "web-sessions has no step that uploads a file",
  route: "LinkedIn's own app",
} as const satisfies Why;

/**
 * Adding a role or a school: LinkedIn's form has a switch that tells the person's network, and
 * web-sessions reads a control's `checked` attribute, the form's starting default, never its live
 * state, so the worker cannot verify the switch stands as the person asked.
 */
export const SHARE_UNVERIFIED = {
  reason:
    "web-sessions cannot read a switch's live state, so whether the entry is shared with the person's network cannot be verified",
  route: APP,
} as const satisfies Why;

/** Each function that refuses, by its export name: why, and the route that does it. */
export const WHY = {
  addReaction: {
    reason: `${TERMS} like or react to posts`,
    route: APP_OR_SITE,
  },
  applyJob: {
    reason: `an application sends the person's details and CV to an employer, and ${UPLOAD.reason}`,
    route: UPLOAD.route,
  },
  changeAccount: {
    reason:
      "changing the account's email or password, or closing it, asks for the person's own password, which web-sessions withholds from every worker, and this worker declares no settings page",
    route: "LinkedIn's own settings, by the person",
  },
  createComment: {
    reason: `${TERMS} comment on posts`,
    route: APP_OR_SITE,
  },
  createPost: { reason: `${TERMS} create posts`, route: APP },
  endorse: {
    reason: `${TERMS} drive engagement, and an endorsement or a recommendation lands on another member's profile`,
    route: APP_OR_SITE,
  },
  followMember: {
    reason: `${TERMS} drive engagement, following members, companies and pages included`,
    route: APP_OR_SITE,
  },
  getPerson: {
    reason: `${TERMS} scrape or copy members' profiles, and viewing a profile while signed in shows in that member's "Who viewed your profile"`,
    route:
      "exa::web::search with category people, for what is public about the member on the web, not their LinkedIn profile",
  },
  inviteConnection: {
    reason: `${TERMS} add contacts or send invitations`,
    route: APP_OR_SITE,
  },
  readFeed: {
    reason: `${TERMS} scrape or copy the service, the feed included`,
    route: APP_OR_SITE,
  },
  searchJobs: {
    reason: `${TERMS} scrape or copy the service, its job listings included`,
    route: APP_OR_SITE,
  },
  sendMessage: { reason: `${TERMS} send messages`, route: APP },
  setPhoto: UPLOAD,
} as const satisfies Record<string, Why>;
