// The handlers of what no route reaches yet: each fails with NotOffered, naming what is missing
// and the route planned, so a caller learns of the gap instead of meeting silence. When a route
// is built, the contract stays and only its handler here changes.
import { Effect } from "effect";
import { implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect";

import {
  admitParticipant,
  createPoll,
  downloadRecording,
  joinConference,
  leaveConference,
  listChat,
  listWaiting,
  muteParticipant,
  NotOffered,
  removeParticipant,
  sendChat,
  setBreakoutRooms,
  startLiveStream,
  startRecording,
  stopRecording,
} from "./planned-contracts.ts";
import { note } from "./request.ts";
import type { Failure } from "./shared.ts";

// In a call as the account: the stock browser worker on meet.google.com. (Google's Meet Media
// API, which received a call's audio and video, was a Developer Preview Google discontinued; its
// endpoints shut down on 15 January 2027.)
const IN_CALL =
  "iii's browser worker in the call on meet.google.com, with the account signed in to Google in its profile (a person signs in there once; nothing here signs in)";

// A Workspace meeting with continuous meeting chat keeps its chat in a Google Chat space linked
// to the calendar event, which the Chat API may reach; that route is not checked yet.
const CHAT = `${IN_CALL}; for a Workspace meeting with continuous meeting chat, the Google Chat space linked to its calendar event, through the Chat API`;

const refuse = <I, O>(
  contract: FunctionSpec<I, O, NotOffered | typeof Failure.Type>,
  capability: string,
  route = IN_CALL,
  why: "not_in_api" | "needs_connect" = "not_in_api"
) =>
  implement(contract, () =>
    note({ planned: contract.id }).pipe(
      Effect.andThen(Effect.fail(new NotOffered({ capability, route, why })))
    )
  );

export const plannedLive = [
  refuse(
    joinConference,
    "taking part in a call: being heard and seen, sharing a screen, raising a hand, reacting, captions"
  ),
  refuse(leaveConference, "leaving a call"),
  refuse(listWaiting, "seeing who asks to join"),
  refuse(admitParticipant, "letting in people who ask to join"),
  refuse(removeParticipant, "removing someone from a call"),
  refuse(muteParticipant, "muting someone, or everyone"),
  refuse(sendChat, "writing in a call's chat", CHAT),
  refuse(listChat, "reading a call's chat", CHAT),
  refuse(
    startRecording,
    "starting a recording, transcript or Gemini's notes during a call"
  ),
  refuse(
    stopRecording,
    "stopping a recording, transcript or Gemini's notes during a call"
  ),
  refuse(
    downloadRecording,
    "downloading a recording",
    "google-drive::files::download with the recording's drive_file_id, once connect carries bytes (its files change answers base64 up to most_answer_megabytes, 10 MB by default, and most recordings are larger) and they can go into iii's storage worker",
    "needs_connect"
  ),
  refuse(createPoll, "running a poll or Q&A in a call"),
  refuse(setBreakoutRooms, "setting up breakout rooms"),
  refuse(startLiveStream, "live streaming a call"),
];
