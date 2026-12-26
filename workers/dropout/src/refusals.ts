/** Something a person does in Dropout that this worker does not. */
export interface Refusal {
  readonly capability: string;
}

export const REASON =
  "This operation is not implemented in the Dropout worker.";
export const ROUTE = "an implementation for the signed-in site";

export const refusals = {
  history: { capability: "reading what the person has watched on Dropout" },
  listAdd: { capability: "adding a series or video to My List" },
  listRemove: { capability: "taking a series or video off My List" },
  membershipChange: {
    capability: "changing or cancelling the person's Dropout membership",
  },
  profiles: { capability: "listing an account's viewer profiles" },
  progress: { capability: "reading how far the person got in Dropout videos" },
  releases: { capability: "reading what is new on Dropout" },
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
