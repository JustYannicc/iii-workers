// Why each function refuses, and the route it names. Dropout is a Vimeo OTT storefront, and the
// Vimeo OTT API serves the store's owner, not its viewers: there is no API for a viewer's account.
// The route a refusal names is the signed-in web sessions route, which this worker does not have;
// its public catalogue names the same route as a signed-out visitor. The profile each account
// reads is the `profiles` setting.

/** Something a person does in Dropout, and whether it needs their account. */
export interface Plan {
  readonly capability: string;
  /** Dropout's public catalogue, which needs no account. */
  readonly catalogue?: true;
}

export const REASON =
  "Dropout has no API for a viewer's account: the Vimeo OTT API it runs on serves the store's owner, not its viewers.";

export const CATALOGUE_REASON =
  "Dropout's series, seasons and search are public, but it has no API for them, so they take the same route as the rest, as a signed-out visitor.";

export const ROUTE = "the signed-in web sessions route";
export const CATALOGUE_ROUTE =
  "the web sessions route, as a signed-out visitor";

export const reasonFor = (plan: Plan) =>
  plan.catalogue === true ? CATALOGUE_REASON : REASON;

export const routeFor = (plan: Plan) =>
  plan.catalogue === true ? CATALOGUE_ROUTE : ROUTE;

export const plans = {
  episodes: { capability: "Listing a season's episodes", catalogue: true },
  history: { capability: "Reading what the person has watched on Dropout" },
  listAdd: { capability: "Adding a series or video to My List" },
  listItems: { capability: "Reading My List or Continue Watching" },
  listRemove: { capability: "Taking a series or video off My List" },
  lists: { capability: "Listing the person's Dropout lists" },
  membershipChange: {
    capability: "Changing or cancelling the person's Dropout membership",
  },
  profiles: { capability: "Listing an account's viewer profiles" },
  progress: { capability: "Reading how far the person got in Dropout videos" },
  releases: { capability: "Reading what is new on Dropout" },
  search: { capability: "Searching Dropout", catalogue: true },
  series: { capability: "Listing Dropout's series", catalogue: true },
  seriesOne: {
    capability: "Reading a series and its seasons",
    catalogue: true,
  },
  setProgress: {
    capability: "Setting where the person stands in a Dropout video",
  },
  subscriptions: { capability: "Reading the person's Dropout membership" },
} as const satisfies Record<string, Plan>;

/** What Dropout's own app does not let a person do, so no route can. */
export const WATCHED = {
  capability: "Marking a Dropout video watched or not watched",
  reason:
    "Dropout's own app has no control for it: a video counts as watched when it is played to its end. Set its progress to its end, or to 0, instead.",
} as const;
