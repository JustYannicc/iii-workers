// What a person can do in Gmail but Google's API does not offer to their own sign-in. Each is a
// function under the name it will keep, which refuses with NotOffered: what is missing, and the
// route planned for it, so a gap is visible to a caller and never silent.
import { Effect, Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction, implement } from "iii-effect";
import type { Implementation } from "iii-effect";

import { service } from "./service.ts";

/** Google's API does not offer this to a person's own sign-in; `route` says what will. */
export class NotOffered extends Schema.TaggedError<NotOffered>()("NotOffered", {
  capability: Schema.String,
  reason: Schema.String,
  route: Schema.String,
}) {
  override get message() {
    return `${this.capability} is not available yet: ${this.reason} Planned route: ${this.route}`;
  }
}

const BROWSER =
  "iii's browser worker driving Gmail's own page, with the account signed in once in the browser worker's profile by a person.";
const NO_API = "Google's Gmail API does not offer it.";
const ADMIN_ONLY =
  "Google's API allows it only to a Workspace administrator's service account with domain-wide authority, never to a person's own sign-in.";
const FULL_SCOPE =
  "It needs Google's widest Gmail scope (https://mail.google.com/), which this worker does not ask for; Gmail deletes the trash and spam for good after 30 days by itself.";
const FULL_ROUTE =
  "a separate full-access Gmail service in connect that an account turns on only when it wants permanent deletes.";

const lives: Implementation<
  { readonly account?: string },
  Record<string, never>,
  NotOffered | typeof service.Failure.Type,
  never
>[] = [];

const refusal = (
  id: string,
  kind: "reads" | "writes",
  capability: string,
  reason: string,
  route: string
) => {
  const spec = defineFunction({
    ...(kind === "reads" ? reads : writes),
    description: `${capability}. Not available yet: ${reason} It refuses with NotOffered until its planned route is built.`,
    error: Schema.Union([service.Failure, NotOffered]),
    id,
    input: Schema.Struct({ account: service.account }),
    output: Schema.Struct({}),
  });
  lives.push(
    implement(spec, () =>
      Effect.fail(new NotOffered({ capability, reason, route }))
    )
  );
  return spec;
};

export const muteThread = refusal(
  "gmail::threads::mute",
  "writes",
  "Muting a conversation",
  NO_API,
  BROWSER
);
export const reportPhishing = refusal(
  "gmail::messages::report-phishing",
  "writes",
  "Reporting a message as phishing",
  NO_API,
  BROWSER
);
export const listTemplates = refusal(
  "gmail::templates::list",
  "reads",
  "Listing saved templates",
  NO_API,
  BROWSER
);
export const saveTemplate = refusal(
  "gmail::templates::save",
  "writes",
  "Saving a draft as a template",
  NO_API,
  BROWSER
);
export const sendConfidential = refusal(
  "gmail::messages::send-confidential",
  "writes",
  "Sending in confidential mode (expiry, passcode)",
  NO_API,
  BROWSER
);
export const getDisplay = refusal(
  "gmail::settings::display::get",
  "reads",
  "Reading Gmail's display and behaviour settings: inbox type and tabs, reading pane, density, conversation view, undo-send period, smart compose and reply, nudges, keyboard shortcuts, stars, notifications, auto-advance",
  NO_API,
  BROWSER
);
export const updateDisplay = refusal(
  "gmail::settings::display::update",
  "writes",
  "Changing Gmail's display and behaviour settings: inbox type and tabs, reading pane, density, conversation view, undo-send period, smart compose and reply, nudges, keyboard shortcuts, stars, notifications, auto-advance",
  NO_API,
  BROWSER
);
export const checkMailFrom = refusal(
  "gmail::settings::accounts::check-mail-from",
  "writes",
  "Checking mail from other accounts, and importing mail and contacts",
  NO_API,
  BROWSER
);
export const updateAutoForwarding = refusal(
  "gmail::settings::auto-forwarding::update",
  "writes",
  "Turning auto-forwarding on or off",
  ADMIN_ONLY,
  BROWSER
);
export const createForwardingAddress = refusal(
  "gmail::settings::forwarding-addresses::create",
  "writes",
  "Adding a forwarding address",
  ADMIN_ONLY,
  BROWSER
);
export const deleteForwardingAddress = refusal(
  "gmail::settings::forwarding-addresses::delete",
  "writes",
  "Removing a forwarding address",
  ADMIN_ONLY,
  BROWSER
);
export const createSendAs = refusal(
  "gmail::send-as::create",
  "writes",
  "Adding a send-as address",
  ADMIN_ONLY,
  BROWSER
);
export const deleteSendAs = refusal(
  "gmail::send-as::delete",
  "writes",
  "Removing a send-as address",
  ADMIN_ONLY,
  BROWSER
);
export const verifySendAs = refusal(
  "gmail::send-as::verify",
  "writes",
  "Sending a send-as address its verification email again",
  ADMIN_ONLY,
  BROWSER
);
export const listDelegates = refusal(
  "gmail::settings::delegates::list",
  "reads",
  "Listing who may read and send as the account (delegates)",
  ADMIN_ONLY,
  BROWSER
);
export const createDelegate = refusal(
  "gmail::settings::delegates::create",
  "writes",
  "Granting someone access to the account (a delegate)",
  ADMIN_ONLY,
  BROWSER
);
export const deleteDelegate = refusal(
  "gmail::settings::delegates::delete",
  "writes",
  "Removing a delegate",
  ADMIN_ONLY,
  BROWSER
);
export const deleteForever = refusal(
  "gmail::messages::delete-forever",
  "writes",
  "Deleting messages for good",
  FULL_SCOPE,
  FULL_ROUTE
);
export const emptyTrash = refusal(
  "gmail::trash::empty",
  "writes",
  "Emptying the trash",
  FULL_SCOPE,
  FULL_ROUTE
);
export const emptySpam = refusal(
  "gmail::spam::empty",
  "writes",
  "Emptying spam",
  FULL_SCOPE,
  FULL_ROUTE
);

/** Every refusing function, to serve. */
export const refusalFunctions = lives;
