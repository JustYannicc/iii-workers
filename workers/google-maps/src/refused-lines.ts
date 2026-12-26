// The lines of what others would see, as the person approving will read them once a route is built;
// each of these refuses every call today. A place comes by its id: with the route comes its name,
// held against Google.
import type { reportIncident } from "./contracts.ts";
import { quoted, whole, addressSaid, personSaid } from "./words.ts";
import type { Line } from "./words.ts";

interface Whose {
  readonly account?: string | undefined;
}

interface OnPlace extends Whose {
  readonly place_id: string;
}

export const shareListLine = (
  input: Whose & { readonly name: string }
): Line => ({
  account: input.account,
  says: () =>
    `Turn on the link of the list ${whole(input.name)}: anyone who has it sees its places and notes`,
});

export const reviewLine = (
  input: OnPlace & { readonly rating: number; readonly text?: string }
): Line => ({
  account: input.account,
  says: ({ most }) =>
    `Review the place ${whole(input.place_id)} PUBLICLY in the person's name: ${input.rating} of 5 stars, ${input.text === undefined ? "without words" : quoted(input.text, most)}. It replaces any earlier review of theirs`,
});

export const photoLine = (
  input: OnPlace & { readonly image_url: string }
): Line => ({
  account: input.account,
  says: ({ most }) =>
    `Add the photo at ${addressSaid(input.image_url, most)} to the place ${whole(input.place_id)}, PUBLIC in the person's name, with where it was taken`,
  tooLong: "The photo's address is too long to show",
});

export const editLine = (
  input: Whose & { readonly change: string; readonly place_id?: string }
): Line => ({
  account: input.account,
  says: ({ most }) =>
    `Suggest to Google for ${input.place_id === undefined ? "a place Maps does not have" : `the place ${whole(input.place_id)}`}: ${quoted(input.change, most)}. Everyone sees it once accepted`,
});

export const bookLine = (
  input: OnPlace & { readonly party_size?: number; readonly time: string }
): Line => ({
  account: input.account,
  says: () =>
    `Book the place ${whole(input.place_id)} for ${input.party_size ?? "an unsaid number of"} people, ${whole(input.time)}, in the person's name, if it wants no card, deposit or prepayment`,
});

export const locationLine = (
  input: Whose & { readonly minutes?: number; readonly with: string }
): Line => ({
  account: input.account,
  says: ({ most }) =>
    `Show ${personSaid(input.with, most)} where the person is, LIVE, ${input.minutes === undefined ? "with no end given" : `for ${input.minutes} minutes`}`,
});

const INCIDENTS = {
  closure: "a closed road",
  crash: "a crash",
  hazard: "a hazard",
  slowdown: "a slowdown",
  "speed-check": "a speed check",
} as const;

export const incidentLine = (
  input: typeof reportIncident.input.Type
): Line => ({
  account: input.account,
  says: () =>
    `Report ${INCIDENTS[input.kind]} at ${input.location.latitude}, ${input.location.longitude} to every driver on Maps`,
});
