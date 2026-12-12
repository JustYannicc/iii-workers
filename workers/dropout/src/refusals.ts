// Why each function that reads or changes something in Dropout refuses, and the route it names.
// Dropout is a Vimeo OTT storefront, and the Vimeo OTT API serves the store's owner, not its
// viewers: there is no API for a viewer's account. The route a refusal names is the signed-in web
// sessions route, which web-sessions runs and this worker does not call; its public catalogue names
// the same route as a signed-out visitor. The profile each account reads is the `profiles` setting.

/** Something a person does in Dropout, and whether it needs their account. */
export interface Refusal {
  readonly capability: string;
  /** Dropout's public catalogue, which needs no account. */
  readonly catalogue?: true;
}

/** What the engine shows for the worker, beside its functions. */
export const WORKER_DESCRIPTION =
  "Dropout behind the watching layer: every function that reads or changes something in Dropout refuses with NotOffered, naming the web sessions route it needs, or with NotPossible where Dropout has no control for it.";

export const REASON =
  "Dropout has no API for a viewer's account: the Vimeo OTT API it runs on serves the store's owner, not its viewers.";

export const CATALOGUE_REASON =
  "Dropout's series, seasons and search are public, but it has no API for them, so they take the same route as the rest, as a signed-out visitor.";

export const ROUTE = "the signed-in web sessions route";
export const CATALOGUE_ROUTE =
  "the web sessions route, as a signed-out visitor";

export const reasonFor = (refusal: Refusal) =>
  refusal.catalogue === true ? CATALOGUE_REASON : REASON;

export const routeFor = (refusal: Refusal) =>
  refusal.catalogue === true ? CATALOGUE_ROUTE : ROUTE;

export const refusals = {
  episodes: { capability: "listing a season's episodes", catalogue: true },
  history: { capability: "reading what the person has watched on Dropout" },
  listAdd: { capability: "adding a series or video to My List" },
  listItems: { capability: "reading My List or Continue Watching" },
  listRemove: { capability: "taking a series or video off My List" },
  lists: { capability: "listing the person's Dropout lists" },
  membershipChange: {
    capability: "changing or cancelling the person's Dropout membership",
  },
  profiles: { capability: "listing an account's viewer profiles" },
  progress: { capability: "reading how far the person got in Dropout videos" },
  releases: { capability: "reading what is new on Dropout" },
  search: { capability: "searching Dropout", catalogue: true },
  series: { capability: "listing Dropout's series", catalogue: true },
  seriesOne: {
    capability: "reading a series and its seasons",
    catalogue: true,
  },
  setProgress: {
    capability: "setting where the person stands in a Dropout video",
  },
  subscriptions: { capability: "reading the person's Dropout membership" },
} as const satisfies Record<string, Refusal>;

/** What Dropout's own app does not let a person do, so no route can. */
export const WATCHED = {
  capability: "marking a Dropout video watched or not watched",
  reason:
    "Dropout's own app has no control for it: a video counts as watched when it is played to its end. Set its progress to its end, or to 0, instead.",
} as const;
