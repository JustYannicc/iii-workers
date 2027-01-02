// What this worker serves behind the `watching` layer: its feeds as subscriptions, its episodes as
// releases, what is begun as a list, and where the person is in each, all kept here since a feed
// knows nothing of its listeners.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { backendContracts, Item } from "watching/backend-contracts";

import { NoSuchEpisode } from "./episode-errors.ts";
import { StoreUnavailable } from "./errors.ts";
import { EpisodeId } from "./shapes.ts";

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

export const episodeItem = defineFunction({
  title: "Get an episode ready to save",
  description:
    "One podcast episode as the watching layer has it: the item watching::later::save and watching::history::record take. Its feed need not be followed.",
  error: Schema.Union([NoSuchEpisode, StoreUnavailable]),
  id: "podcasts::episodes::item",
  input: Schema.Struct({ id: EpisodeId }),
  output: Schema.Struct({ item: Item }),
  readOnly: true,
});
