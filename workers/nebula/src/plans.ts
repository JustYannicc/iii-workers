// Why each function refuses, and the route it names. Nebula has no public API for a viewer's
// account. The route a refusal names is the signed-in web sessions route, which this worker does
// not have; its catalogue, which needs no account, names the same route.

/** Something a person does in Nebula, and whether it needs their account. */
export interface Plan {
  readonly capability: string;
  /** Nebula's public catalogue, which needs no account. */
  readonly catalogue?: true;
}

export const REASON = "Nebula has no public API for a viewer's account.";

export const CATALOGUE_REASON =
  "Nebula's catalogue needs no account, but Nebula offers no sanctioned API for it, so it takes the same route as the rest.";

export const ROUTE = "the signed-in web sessions route";

export const reasonFor = (plan: Plan) =>
  plan.catalogue === true ? CATALOGUE_REASON : REASON;

export const plans = {
  categories: {
    capability: "Listing Nebula's categories",
    catalogue: true,
  },
  channel: { capability: "Reading a creator's channel" },
  channelVideos: {
    capability:
      "Listing a creator's videos, a podcast's episodes or a class's lessons",
    catalogue: true,
  },
  follow: { capability: "Following or unfollowing a creator" },
  history: { capability: "Reading what the person has watched on Nebula" },
  listAdd: {
    capability: "Adding a video to Watch Later, or saving a podcast episode",
  },
  listItems: { capability: "Reading the items on a Nebula list" },
  listRemove: {
    capability: "Taking a video off Watch Later, or unsaving a podcast episode",
  },
  lists: { capability: "Listing the person's Nebula lists" },
  membership: { capability: "Reading the person's Nebula membership" },
  membershipChange: {
    capability: "Changing or cancelling the person's Nebula membership",
  },
  progress: { capability: "Reading how far the person got in Nebula videos" },
  releases: {
    capability: "Reading what is new from the creators the person follows",
  },
  search: { capability: "Searching Nebula", catalogue: true },
  setProgress: {
    capability: "Setting where the person stands in a Nebula video",
  },
  subscriptions: {
    capability: "Listing the creators the person follows on Nebula",
  },
  video: { capability: "Reading one Nebula video", catalogue: true },
  videos: { capability: "Browsing Nebula's catalogue", catalogue: true },
  watched: { capability: "Marking a Nebula video watched or not watched" },
} as const satisfies Record<string, Plan>;
