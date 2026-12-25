// The functions for what a person can do in Google Contacts that Google's People API does not
// offer. Each fails with NotOffered, naming the capability and the planned route, so the gap is
// visible to every caller; when the route is built, the handler changes and the contract stays.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { refusing } from "person-approval";

import {
  addDelegate,
  contactHistory,
  deleteOtherContacts,
  describeAddDelegate,
  describeDeleteOtherContacts,
  describeEmptyTrash,
  describeRemoveDelegate,
  describeUndoChanges,
  emptyTrash,
  frequentPeople,
  getFileAs,
  getSettings,
  listDelegates,
  listTrash,
  NotOffered,
  removeDelegate,
  restoreTrash,
  undoChanges,
  updateFileAs,
  updateSettings,
} from "./contracts/planned.ts";
import {
  addDelegateLine,
  deleteOthersLine,
  emptyTrashLine,
  removeDelegateLine,
  undoChangesLine,
} from "./lines.ts";
import { describing } from "./takes.ts";

/**
 * The browser route: iii's `browser` worker drives Google Contacts' own page in its shared,
 * persistent profile. It needs the account signed in to Google there once, by a person
 * (`browser::handoff` for the password and second factor); this worker never signs in.
 */
const browser = (page: string) =>
  `iii's browser worker on ${page} in a browser profile where a person has signed in to this Google account once`;

const refuse = <I, O, E>(
  contract: FunctionSpec<I, O, E | NotOffered>,
  capability: string,
  route: string
) =>
  implement(contract, () =>
    Effect.gen(function* notOffered() {
      const log = yield* EvlogLogger;
      log.set({ planned: { capability } });
      return yield* new NotOffered({ capability, route });
    })
  );

const restoreTrashLive = implement(
  restoreTrash,
  refusing(
    restoreTrash,
    () =>
      new NotOffered({
        capability: "restoring contacts from the Trash",
        route: browser("contacts.google.com/trash"),
      })
  )
);
const updateSettingsLive = implement(
  updateSettings,
  refusing(
    updateSettings,
    () =>
      new NotOffered({
        capability: "changing Contacts settings",
        route: browser(
          "contacts.google.com settings and Google Account's interaction settings"
        ),
      })
  )
);
const updateFileAsLive = implement(
  updateFileAs,
  refusing(
    updateFileAs,
    () =>
      new NotOffered({
        capability: "setting File as",
        route: browser("the contact's edit page on contacts.google.com"),
      })
  )
);
const addDelegateLive = implement(
  addDelegate,
  refusing(
    addDelegate,
    () =>
      new NotOffered({
        capability: "contact delegation to a person",
        route: `${browser("contacts.google.com (Delegate access)")}; an administrator can use the Admin SDK's Contact Delegation API instead`,
      })
  )
);
const removeDelegateLive = implement(
  removeDelegate,
  refusing(
    removeDelegate,
    () =>
      new NotOffered({
        capability: "contact delegation to a person",
        route: `${browser("contacts.google.com (Delegate access)")}; an administrator can use the Admin SDK's Contact Delegation API instead`,
      })
  )
);
const emptyTrashLive = implement(
  emptyTrash,
  refusing(
    emptyTrash,
    () =>
      new NotOffered({
        capability: "deleting contacts forever from the Trash",
        route: browser("contacts.google.com/trash"),
      })
  )
);
const undoChangesLive = implement(
  undoChanges,
  refusing(
    undoChanges,
    () =>
      new NotOffered({
        capability: "Undo changes (putting contacts back as they were)",
        route: browser("contacts.google.com (Fix & manage, Undo changes)"),
      })
  )
);
const deleteOtherContactsLive = implement(
  deleteOtherContacts,
  refusing(
    deleteOtherContacts,
    () =>
      new NotOffered({
        capability: "deleting other contacts",
        route: browser("contacts.google.com/other"),
      })
  )
);

export const plannedLive = [
  refuse(
    listTrash,
    "the Trash of deleted contacts",
    browser("contacts.google.com/trash")
  ),
  restoreTrashLive,
  emptyTrashLive,
  describing(describeEmptyTrash, emptyTrashLine),
  undoChangesLive,
  describing(describeUndoChanges, undoChangesLine),
  refuse(
    contactHistory,
    "a contact's change history",
    browser("the contact's page on contacts.google.com (History)")
  ),
  refuse(
    frequentPeople,
    "the frequently contacted list",
    browser("contacts.google.com/frequent")
  ),
  deleteOtherContactsLive,
  describing(describeDeleteOtherContacts, deleteOthersLine),
  refuse(
    getSettings,
    "Contacts settings",
    browser(
      "contacts.google.com settings and Google Account's interaction settings"
    )
  ),
  updateSettingsLive,
  refuse(
    listDelegates,
    "contact delegation to a person",
    `${browser("contacts.google.com (Delegate access)")}; an administrator can use the Admin SDK's Contact Delegation API instead`
  ),
  addDelegateLive,
  describing(describeAddDelegate, addDelegateLine),
  removeDelegateLive,
  describing(describeRemoveDelegate, removeDelegateLine),
  refuse(
    getFileAs,
    "reading File as",
    browser("the contact's edit page on contacts.google.com")
  ),
  updateFileAsLive,
] as const;
