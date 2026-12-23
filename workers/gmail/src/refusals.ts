// The handlers of what this worker cannot do, mostly because Google's API does not offer it: each fails with NotOffered, saying why and
// what route is planned. The contracts, with the inputs they will keep, are in refusal-contracts.ts.
import { Effect } from "effect";
import { implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";

import { NotOffered } from "./not-offered.ts";
import {
  checkMailFrom,
  createDelegate,
  createForwardingAddress,
  createSendAs,
  deleteDelegate,
  deleteForever,
  deleteForwardingAddress,
  deleteSendAs,
  emptySpam,
  emptyTrash,
  getDisplay,
  getStorage,
  listDelegates,
  listTemplates,
  muteThread,
  reportPhishing,
  saveTemplate,
  sendConfidential,
  updateAutoForwarding,
  updateDisplay,
  verifySendAs,
} from "./refusal-contracts.ts";
import type { service } from "./service.ts";

export { NotOffered } from "./not-offered.ts";

const BROWSER =
  "iii's browser worker driving Gmail's own page, with the account signed in once in the browser worker's profile by a person.";
const NO_API = "Google's Gmail API does not offer it.";
const ADMIN_ONLY =
  "Google's API allows it only to a Workspace administrator's service account with domain-wide authority, never to a person's own sign-in.";
const NOT_BUILT =
  "Gmail's API offers it and a new sign-in allows it, but this worker does not do it yet; Gmail deletes the trash and spam for good after 30 days by itself.";
const IN_GMAIL = "Gmail itself, where the person deletes it for good.";

const refuse = <I, O>(
  contract: FunctionSpec<I, O, NotOffered | typeof service.Failure.Type>,
  capability: string,
  reason: string,
  route: string
) =>
  implement(contract, () =>
    Effect.fail(new NotOffered({ capability, reason, route }))
  );

/** Every refusing function, to serve. */
export const refusalFunctions = [
  refuse(muteThread, "Muting a conversation", NO_API, BROWSER),
  refuse(reportPhishing, "Reporting a message as phishing", NO_API, BROWSER),
  refuse(listTemplates, "Listing saved templates", NO_API, BROWSER),
  refuse(saveTemplate, "Saving a draft as a template", NO_API, BROWSER),
  refuse(sendConfidential, "Sending in confidential mode", NO_API, BROWSER),
  refuse(
    getDisplay,
    "Reading Gmail's display and behaviour settings",
    NO_API,
    BROWSER
  ),
  refuse(
    updateDisplay,
    "Changing Gmail's display and behaviour settings",
    NO_API,
    BROWSER
  ),
  refuse(checkMailFrom, "Checking mail from another account", NO_API, BROWSER),
  refuse(
    getStorage,
    "Reading the storage used",
    "Gmail's API does not report storage; Google Drive's does (about.storageQuota), for the whole account.",
    "the google-drive worker's storage quota, which counts Gmail's share."
  ),
  refuse(
    updateAutoForwarding,
    "Turning auto-forwarding on or off",
    ADMIN_ONLY,
    BROWSER
  ),
  refuse(
    createForwardingAddress,
    "Adding a forwarding address",
    ADMIN_ONLY,
    BROWSER
  ),
  refuse(
    deleteForwardingAddress,
    "Removing a forwarding address",
    ADMIN_ONLY,
    BROWSER
  ),
  refuse(createSendAs, "Adding a send-as address", ADMIN_ONLY, BROWSER),
  refuse(deleteSendAs, "Removing a send-as address", ADMIN_ONLY, BROWSER),
  refuse(
    verifySendAs,
    "Verifying a send-as address again",
    ADMIN_ONLY,
    BROWSER
  ),
  refuse(listDelegates, "Listing delegates", ADMIN_ONLY, BROWSER),
  refuse(
    createDelegate,
    "Granting someone access to the account",
    ADMIN_ONLY,
    BROWSER
  ),
  refuse(deleteDelegate, "Removing a delegate", ADMIN_ONLY, BROWSER),
  refuse(deleteForever, "Deleting messages for good", NOT_BUILT, IN_GMAIL),
  refuse(emptyTrash, "Emptying the trash", NOT_BUILT, IN_GMAIL),
  refuse(emptySpam, "Emptying spam", NOT_BUILT, IN_GMAIL),
] as const;
