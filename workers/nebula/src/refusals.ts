/** Something a person does in Nebula, and whether it needs their account. */
export interface Refusal {
  readonly capability: string;
}

export const WORKER_DESCRIPTION =
  "Read Watch Later, saved episodes and followed creators from a connected Nebula account through watching.";

export const ROUTE = "the person to do this in Nebula";

export const REASON = "This operation is not implemented.";

export const refusals = {
  categories: {
    capability: "listing Nebula's categories",
  },
  channel: { capability: "reading a creator's channel" },
  channelVideos: {
    capability:
      "listing a creator's videos, a podcast's episodes or a class's lessons",
  },
  follow: { capability: "following or unfollowing a creator" },
  history: { capability: "reading what the person has watched on Nebula" },
  listAdd: {
    capability: "adding a video to Watch Later, or saving a podcast episode",
  },
  listRemove: {
    capability: "taking a video off Watch Later, or unsaving a podcast episode",
  },
  membership: { capability: "reading the person's Nebula membership" },
  membershipChange: {
    capability: "changing or cancelling the person's Nebula membership",
  },
  progress: { capability: "reading how far the person got in Nebula videos" },
  releases: {
    capability: "reading what is new from the creators the person follows",
  },
  search: { capability: "searching Nebula" },
  setProgress: {
    capability: "setting where the person stands in a Nebula video",
  },
  video: { capability: "reading one Nebula video" },
  videos: { capability: "browsing Nebula's catalogue" },
  watched: { capability: "marking a Nebula video watched or not watched" },
} as const satisfies Record<string, Refusal>;
