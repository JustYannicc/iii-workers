// What this worker serves behind the `watching` layer: its feeds as subscriptions, its episodes as
// releases, what is begun as a list, and where the person is in each, all kept here since a feed
// knows nothing of its listeners.
import { backendContracts } from "watching/backend-contracts";

const watching = backendContracts("podcasts");

export const {
  history: plays,
  listItems,
  lists,
  progress,
  releases,
  setProgress,
  setWatched,
  subscriptions,
  version,
} = watching;

const NO_LISTS = "A feed has no lists to change.";

export const addToList = {
  ...watching.addToList,
  description: `Always refuses with NotPossible. ${NO_LISTS}`,
  refuses: NO_LISTS,
};
export const removeFromList = {
  ...watching.removeFromList,
  keeps: "It always refuses, so nothing is taken off anything.",
  description: `Always refuses with NotPossible. ${NO_LISTS}`,
  refuses: NO_LISTS,
};
