// The handlers of what no route reaches yet: each fails with NotOffered, naming what is missing
// and the route planned, so a caller learns of the gap instead of meeting silence. When a route
// is built, the contract stays and only its handler here changes.
import { Effect } from "effect";
import { implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { refusing, implementDescription } from "person-approval";

import {
  admitParticipant,
  createPoll,
  describeAdmitParticipant,
  describeCreatePoll,
  describeJoinConference,
  describeMuteParticipant,
  describeRemoveParticipant,
  describeSendChat,
  describeSetBreakoutRooms,
  describeStartLiveStream,
  describeStartRecording,
  describeStopRecording,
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

const notOffered = (capability: string, route = IN_CALL) =>
  new NotOffered({ capability, route, why: "not_in_api" });

/** A read has nothing to say it refuses with but its failure. */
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

const joinConferenceLive = implement(
  joinConference,
  refusing(joinConference, () =>
    notOffered(
      "taking part in a call: being heard and seen, sharing a screen, raising a hand, reacting, captions"
    )
  )
);
const leaveConferenceLive = implement(
  leaveConference,
  refusing(leaveConference, () => notOffered("leaving a call"))
);
const admitParticipantLive = implement(
  admitParticipant,
  refusing(admitParticipant, () =>
    notOffered("letting in people who ask to join")
  )
);
const removeParticipantLive = implement(
  removeParticipant,
  refusing(removeParticipant, () => notOffered("removing someone from a call"))
);
const muteParticipantLive = implement(
  muteParticipant,
  refusing(muteParticipant, () => notOffered("muting someone, or everyone"))
);
const sendChatLive = implement(
  sendChat,
  refusing(sendChat, () => notOffered("writing in a call's chat", CHAT))
);
const startRecordingLive = implement(
  startRecording,
  refusing(startRecording, () =>
    notOffered(
      "starting a recording, transcript or Gemini's notes during a call"
    )
  )
);
const stopRecordingLive = implement(
  stopRecording,
  refusing(stopRecording, () =>
    notOffered(
      "stopping a recording, transcript or Gemini's notes during a call"
    )
  )
);
const createPollLive = implement(
  createPoll,
  refusing(createPoll, () => notOffered("running a poll or Q&A in a call"))
);
const setBreakoutRoomsLive = implement(
  setBreakoutRooms,
  refusing(setBreakoutRooms, () => notOffered("setting up breakout rooms"))
);
const startLiveStreamLive = implement(
  startLiveStream,
  refusing(startLiveStream, () => notOffered("live streaming a call"))
);

export const plannedLive = [
  joinConferenceLive,
  leaveConferenceLive,
  admitParticipantLive,
  removeParticipantLive,
  muteParticipantLive,
  sendChatLive,
  startRecordingLive,
  stopRecordingLive,
  createPollLive,
  setBreakoutRoomsLive,
  startLiveStreamLive,
  refuse(listWaiting, "seeing who asks to join"),
  refuse(listChat, "reading a call's chat", CHAT),
  refuse(
    downloadRecording,
    "downloading a recording",
    "Drive's files::download with the recording's drive_file_id, into iii's storage worker; connect carries files, but answers at most most_answer_megabytes (10 by default), and most recordings are larger",
    "needs_connect"
  ),
  implementDescription(describeJoinConference, describeJoinConference.line),
  implementDescription(describeAdmitParticipant, describeAdmitParticipant.line),
  implementDescription(
    describeRemoveParticipant,
    describeRemoveParticipant.line
  ),
  implementDescription(describeMuteParticipant, describeMuteParticipant.line),
  implementDescription(describeSendChat, describeSendChat.line),
  implementDescription(describeStartRecording, describeStartRecording.line),
  implementDescription(describeStopRecording, describeStopRecording.line),
  implementDescription(describeCreatePoll, describeCreatePoll.line),
  implementDescription(describeSetBreakoutRooms, describeSetBreakoutRooms.line),
  implementDescription(describeStartLiveStream, describeStartLiveStream.line),
] as const;
