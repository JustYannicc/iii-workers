// The handlers of what this worker cannot do, mostly because Google's API does not offer it: each fails with NotOffered, saying why and
// what route is planned. The contracts, with the inputs they will keep, are in refusal-contracts.ts.
import { Effect } from "effect";
import { implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { refusing } from "person-approval";

import { NotOffered } from "./not-offered.ts";
import {
  ADMIN_ONLY,
  checkMailFrom,
  createDelegate,
  createForwardingAddress,
  createSendAs,
  deleteDelegate,
  deleteForever,
  deleteForwardingAddress,
  deleteSendAs,
  describeCheckMailFrom,
  describeCreateDelegate,
  describeCreateForwardingAddress,
  describeCreateSendAs,
  describeDeleteDelegate,
  describeDeleteForever,
  describeDeleteForwardingAddress,
  describeDeleteSendAs,
  describeEmptySpam,
  describeEmptyTrash,
  describeReportPhishing,
  describeSaveTemplate,
  describeSendConfidential,
  describeUpdateAutoForwarding,
  describeVerifySendAs,
  emptySpam,
  emptyTrash,
  ENDED,
  getDisplay,
  getStorage,
  listDelegates,
  listTemplates,
  muteThread,
  NO_API,
  NOT_BUILT,
  reportPhishing,
  saveTemplate,
  sendConfidential,
  updateAutoForwarding,
  updateDisplay,
  verifySendAs,
} from "./refusal-contracts.ts";
import {
  addDelegateLine,
  addForwardingLine,
  addSendAsLine,
  checkMailLine,
  confidentialLine,
  deleteForeverLine,
  emptySpamLine,
  emptyTrashLine,
  forwardAllLine,
  phishingLine,
  removeDelegateLine,
  removeForwardingLine,
  removeSendAsLine,
  saveTemplateLine,
  verifyLine,
} from "./refusal-lines.ts";
import type { service } from "./service.ts";
import { describing } from "./takes.ts";

export { NotOffered } from "./not-offered.ts";

const BROWSER =
  "iii's browser worker driving Gmail's own page, with the account signed in once in the browser worker's profile by a person.";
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

const notOffered =
  (capability: string, reason: string, route = BROWSER) =>
  () =>
    new NotOffered({ capability, reason, route });

const muteThreadLive = implement(
  muteThread,
  refusing(muteThread, notOffered("Muting a conversation", NO_API))
);
const reportPhishingLive = implement(
  reportPhishing,
  refusing(
    reportPhishing,
    notOffered("Reporting a message as phishing", NO_API)
  )
);
const sendConfidentialLive = implement(
  sendConfidential,
  refusing(sendConfidential, notOffered("Sending in confidential mode", NO_API))
);
const updateDisplayLive = implement(
  updateDisplay,
  refusing(
    updateDisplay,
    notOffered("Changing Gmail's display and behaviour settings", NO_API)
  )
);
const checkMailFromLive = implement(
  checkMailFrom,
  refusing(
    checkMailFrom,
    () =>
      new NotOffered({
        capability: "Checking mail from another account",
        reason: ENDED,
        route: "none; the other provider can forward its mail to this account.",
      })
  )
);
const updateAutoForwardingLive = implement(
  updateAutoForwarding,
  refusing(
    updateAutoForwarding,
    notOffered("Turning auto-forwarding on or off", ADMIN_ONLY)
  )
);
const createForwardingAddressLive = implement(
  createForwardingAddress,
  refusing(
    createForwardingAddress,
    notOffered("Adding a forwarding address", ADMIN_ONLY)
  )
);
const deleteForwardingAddressLive = implement(
  deleteForwardingAddress,
  refusing(
    deleteForwardingAddress,
    notOffered("Removing a forwarding address", ADMIN_ONLY)
  )
);
const createSendAsLive = implement(
  createSendAs,
  refusing(createSendAs, notOffered("Adding a send-as address", ADMIN_ONLY))
);
const verifySendAsLive = implement(
  verifySendAs,
  refusing(
    verifySendAs,
    notOffered("Verifying a send-as address again", ADMIN_ONLY)
  )
);
const createDelegateLive = implement(
  createDelegate,
  refusing(
    createDelegate,
    notOffered("Granting someone access to the account", ADMIN_ONLY)
  )
);
const deleteDelegateLive = implement(
  deleteDelegate,
  refusing(deleteDelegate, notOffered("Removing a delegate", ADMIN_ONLY))
);
const saveTemplateLive = implement(
  saveTemplate,
  refusing(saveTemplate, notOffered("Saving a draft as a template", NO_API))
);
const deleteSendAsLive = implement(
  deleteSendAs,
  refusing(deleteSendAs, notOffered("Removing a send-as address", ADMIN_ONLY))
);
const deleteForeverLive = implement(
  deleteForever,
  refusing(
    deleteForever,
    notOffered("Deleting messages for good", NOT_BUILT, IN_GMAIL)
  )
);
const emptyTrashLive = implement(
  emptyTrash,
  refusing(emptyTrash, notOffered("Emptying the trash", NOT_BUILT, IN_GMAIL))
);
const emptySpamLive = implement(
  emptySpam,
  refusing(emptySpam, notOffered("Emptying spam", NOT_BUILT, IN_GMAIL))
);

/** Every refusing function, to serve. */
export const refusalFunctions = [
  muteThreadLive,
  reportPhishingLive,
  describing(describeReportPhishing, phishingLine),
  refuse(listTemplates, "Listing saved templates", NO_API, BROWSER),
  saveTemplateLive,
  describing(describeSaveTemplate, saveTemplateLine),
  sendConfidentialLive,
  describing(describeSendConfidential, confidentialLine),
  refuse(
    getDisplay,
    "Reading Gmail's display and behaviour settings",
    NO_API,
    BROWSER
  ),
  updateDisplayLive,
  checkMailFromLive,
  describing(describeCheckMailFrom, checkMailLine),
  refuse(
    getStorage,
    "Reading the storage used",
    "Gmail's API does not report storage; Google Drive's does (about.storageQuota), for the whole account.",
    "the google-drive worker's storage quota, which counts Gmail's share."
  ),
  updateAutoForwardingLive,
  describing(describeUpdateAutoForwarding, forwardAllLine),
  createForwardingAddressLive,
  describing(describeCreateForwardingAddress, addForwardingLine),
  deleteForwardingAddressLive,
  describing(describeDeleteForwardingAddress, removeForwardingLine),
  createSendAsLive,
  describing(describeCreateSendAs, addSendAsLine),
  deleteSendAsLive,
  describing(describeDeleteSendAs, removeSendAsLine),
  verifySendAsLive,
  describing(describeVerifySendAs, verifyLine),
  refuse(listDelegates, "Listing delegates", ADMIN_ONLY, BROWSER),
  createDelegateLive,
  describing(describeCreateDelegate, addDelegateLine),
  deleteDelegateLive,
  describing(describeDeleteDelegate, removeDelegateLine),
  deleteForeverLive,
  describing(describeDeleteForever, deleteForeverLine),
  emptyTrashLive,
  describing(describeEmptyTrash, emptyTrashLine),
  emptySpamLive,
  describing(describeEmptySpam, emptySpamLine),
] as const;
