// Why each function that reads or changes something in Nebula refuses, and the route it names.
// Nebula has no public API for a viewer's account. The route a refusal names is the signed-in web
// sessions route, which web-sessions runs and this worker does not call; its catalogue, which needs
// no account, names the same route.

/** Something a person does in Nebula, and whether it needs their account. */
export interface Refusal {
  readonly capability: string;
  /** Nebula's public catalogue, which needs no account. */
  readonly catalogue?: true;
}

/** What the engine shows for the worker, beside its functions. */
export const WORKER_DESCRIPTION =
  "Nebula behind the watching layer: every function that reads or changes something in Nebula refuses with NotOffered, naming the web sessions route it needs.";

export const REASON = "Nebula has no public API for a viewer's account.";

export const CATALOGUE_REASON =
  "Nebula's catalogue needs no account, but Nebula offers no sanctioned API for it, so it takes the same route as the rest.";

export const ROUTE = "the signed-in web sessions route";

export const reasonFor = (refusal: Refusal) =>
  refusal.catalogue === true ? CATALOGUE_REASON : REASON;

export const refusals = {
  categories: {
    capability: "listing Nebula's categories",
    catalogue: true,
  },
  channel: { capability: "reading a creator's channel" },
  channelVideos: {
    capability:
      "listing a creator's videos, a podcast's episodes or a class's lessons",
    catalogue: true,
  },
  follow: { capability: "following or unfollowing a creator" },
  history: { capability: "reading what the person has watched on Nebula" },
  listAdd: {
    capability: "adding a video to Watch Later, or saving a podcast episode",
  },
  listItems: { capability: "reading the items on a Nebula list" },
  listRemove: {
    capability: "taking a video off Watch Later, or unsaving a podcast episode",
  },
  lists: { capability: "listing the person's Nebula lists" },
  membership: { capability: "reading the person's Nebula membership" },
  membershipChange: {
    capability: "changing or cancelling the person's Nebula membership",
  },
  progress: { capability: "reading how far the person got in Nebula videos" },
  releases: {
    capability: "reading what is new from the creators the person follows",
  },
  search: { capability: "searching Nebula", catalogue: true },
  setProgress: {
    capability: "setting where the person stands in a Nebula video",
  },
  subscriptions: {
    capability: "listing the creators the person follows on Nebula",
  },
  video: { capability: "reading one Nebula video", catalogue: true },
  videos: { capability: "browsing Nebula's catalogue", catalogue: true },
  watched: { capability: "marking a Nebula video watched or not watched" },
} as const satisfies Record<string, Refusal>;
