// What a person can do in Google Meet that no function does yet: mostly what happens inside a
// call, which the Meet REST API does not reach. Each has its function under the name it will
// keep, which refuses with NotOffered naming the planned route, so the gap is never silent.
import { Effect, Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction, implement } from "iii-effect";

import { note } from "./request.ts";
import { account } from "./shared.ts";

/** The function's route is not built: Google's API does not offer it. */
export class NotOffered extends Schema.TaggedError<NotOffered>()("NotOffered", {
  capability: Schema.String,
  route: Schema.String,
  // The same shape as google-photos' NotOffered; here it is always not_in_api.
  why: Schema.Literals(["not_in_api", "needs_connect"]),
}) {
  override get message() {
    return `Google's API does not offer ${this.capability}; planned route: ${this.route}.`;
  }
}

// In a call as the account: the stock browser worker on meet.google.com.
const IN_CALL =
  "iii's browser worker in the call on meet.google.com, signed in to the account in its profile";

const contractOf = (id: string, capability: string, write: boolean) =>
  defineFunction({
    ...(write ? writes : reads),
    description: `Not built yet: ${capability}. Fails with NotOffered, which names the planned route.`,
    error: NotOffered,
    id,
    input: Schema.Struct({ account }),
    output: Schema.Struct({}),
  });

const plans: {
  readonly contract: ReturnType<typeof contractOf>;
  readonly refusal: NotOffered;
}[] = [];

const plan = (
  id: string,
  capability: string,
  { route = IN_CALL, write = true }: { route?: string; write?: boolean } = {}
) => {
  const contract = contractOf(id, capability, write);
  plans.push({
    contract,
    refusal: new NotOffered({ capability, route, why: "not_in_api" }),
  });
  return contract;
};

export const joinConference = plan(
  "google-meet::conferences::join",
  "taking part in a call: being heard and seen, sharing a screen, raising a hand, reacting, captions",
  {
    // Google's Meet Media API, which received a call's audio and video, was a Developer Preview
    // that Google discontinued; its endpoints shut down on 15 January 2027.
    route: IN_CALL,
  }
);
export const admitParticipant = plan(
  "google-meet::participants::admit",
  "letting in people who ask to join"
);
export const removeParticipant = plan(
  "google-meet::participants::remove",
  "removing someone from a call"
);
export const muteParticipant = plan(
  "google-meet::participants::mute",
  "muting someone, or everyone"
);
// A Workspace meeting with continuous meeting chat keeps its chat in a Google Chat space linked
// to the calendar event, which the Chat API may reach; that route is not checked yet.
const CHAT = `${IN_CALL}; for a Workspace meeting with continuous meeting chat, the Google Chat space linked to its calendar event, through the Chat API`;
export const sendChat = plan(
  "google-meet::chat::send",
  "writing in a call's chat",
  { route: CHAT }
);
export const listChat = plan(
  "google-meet::chat::list",
  "reading a call's chat",
  { route: CHAT, write: false }
);
export const startRecording = plan(
  "google-meet::recordings::start",
  "starting a recording, transcript or Gemini's notes during a call (ahead of a call, google-meet::spaces::update turns them on for a space)"
);
export const stopRecording = plan(
  "google-meet::recordings::stop",
  "stopping a recording, transcript or Gemini's notes during a call"
);
export const createPoll = plan(
  "google-meet::polls::create",
  "running a poll or Q&A in a call"
);
export const setBreakoutRooms = plan(
  "google-meet::breakout-rooms::set",
  "setting up breakout rooms"
);
export const startLiveStream = plan(
  "google-meet::live-streams::start",
  "live streaming a call"
);

/** Every planned function, refusing with its route. */
export const plannedLive = plans.map(({ contract, refusal }) =>
  implement(contract, () =>
    note({ planned: contract.id }).pipe(Effect.andThen(Effect.fail(refusal)))
  )
);
