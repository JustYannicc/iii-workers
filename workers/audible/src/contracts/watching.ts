// What Audible serves behind the `watching` layer: the wishlist and the books begun as lists, the
// membership, where the person is in a book, and each book's last position as a play.
import { backendContracts } from "watching/backend-contracts";

import { FINISHED_PLAN, POSITION_PLAN } from "./library.ts";

const watching = backendContracts("audible");

export const watchingVersion = watching.version;
export const watchingLists = watching.lists;
export const watchingListItems = watching.listItems;
export const watchingAddToList = watching.addToList;
export const watchingRemoveFromList = {
  ...watching.removeFromList,
  keeps:
    "The title goes off the wishlist, and list-items::add puts it back at its top.",
};
export const watchingSubscriptions = watching.subscriptions;
export const watchingReleases = {
  ...watching.releases,
  description:
    "Always refuses with NotOffered: this worker does not read which authors and series the person follows.",
};
export const watchingProgress = watching.progress;
export const watchingSetProgress = {
  ...watching.setProgress,
  description: `Always refuses with NotOffered. ${POSITION_PLAN.reason}`,
  refuses: POSITION_PLAN.reason,
};
export const watchingSetWatched = {
  ...watching.setWatched,
  description: `Always refuses with NotOffered. ${FINISHED_PLAN.reason}`,
  refuses: FINISHED_PLAN.reason,
};
export const watchingHistory = {
  ...watching.history,
  description:
    "Each book of the library that was begun, as one play that stands where listening stopped: Audible keeps no single sittings.",
};
