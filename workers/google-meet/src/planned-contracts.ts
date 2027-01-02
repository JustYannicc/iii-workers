// What a person can do in Google Meet that no route reaches yet: mostly what happens inside a
// call, which the Meet REST API does not reach. Each has its contract already, with the input
// and output it will keep, so a caller's code does not change the day its route is built; today
// it fails with NotOffered, naming what is missing and the route planned.
import { Schema } from "effect";
import { reads } from "google-suite";
import { change, refused } from "google-suite/asking";
import { defineFunction } from "iii-effect/contract";

import {
  admitLine,
  chatLine,
  joinLine,
  muteLine,
  pollLine,
  removeLine,
  roomsLine,
  startLine,
  stopLine,
  streamLine,
} from "./planned-lines.ts";
import {
  account,
  ConferenceId,
  Failure,
  IdOf,
  NextPage,
  PageToken,
  SpaceIdOrCode,
} from "./shared.ts";

/** The function's route is not built: Google's API lacks it, or connect cannot carry it yet. */
export class NotOffered extends Schema.TaggedError<NotOffered>()("NotOffered", {
  capability: Schema.String,
  route: Schema.String,
  why: Schema.Literals(["not_in_api", "needs_connect"]),
}) {
  override get message() {
    return this.why === "not_in_api"
      ? `Google's API does not offer ${this.capability}; planned route: ${this.route}.`
      : `${this.capability} waits on connect: ${this.route}.`;
  }
}

const later = (description: string) =>
  `${description} Not built yet: fails with NotOffered, which names the planned route.`;

const refusing = (description: string) => ({
  description: later(description),
  error: Schema.Union([Failure, NotOffered]),
});

const IN_CALL =
  "Google's API does not reach what happens inside a call, and the route through a browser is not built.";

/** One that acts on others in a call: it will ask the person first, once it is built. */
const asksLater = (id: string, description: string) => ({
  description: later(description),
  error: Schema.Union([Failure, NotOffered]),
  id,
  onBehalf: "sends" as const,
  refuses: IN_CALL,
});

const ParticipantId = IdOf(
  "A participant's id, as google-meet::participants::list answers it."
);
export const Artifact = Schema.Literals([
  "recording",
  "transcript",
  "smart_notes",
]);
const When = Schema.String.annotate({ description: "An RFC 3339 time." });

export const { contract: joinConference, describe: describeJoinConference } =
  refused({
    title: "Join a meeting (not offered)",
    ...asksLater(
      "google-meet::conferences::join",
      "Joins a call as the account, with the microphone and camera on or off, to be heard, seen, share a screen, raise a hand, react or read captions."
    ),
    input: Schema.Struct({
      account,
      camera: Schema.optionalKey(Schema.Boolean),
      microphone: Schema.optionalKey(Schema.Boolean),
      space_id: SpaceIdOrCode,
    }),
    line: joinLine,
    output: Schema.Struct({ conference_id: Schema.String }),
  });

export const leaveConference = change({
  title: "Leave a meeting (not offered)",
  description: later("Leaves a call the account joined."),
  error: Schema.Union([Failure, NotOffered]),
  id: "google-meet::conferences::leave",
  refuses: IN_CALL,
  input: Schema.Struct({ account, conference_id: ConferenceId }),
  output: Schema.Struct({ conference_id: Schema.String }),
});

export const listWaiting = defineFunction({
  title: "List who waits to join (not offered)",
  ...reads,
  ...refusing(
    "Lists the people asking to join a call the account hosts, by the names they show."
  ),
  id: "google-meet::participants::waiting",
  input: Schema.Struct({ account, conference_id: ConferenceId }),
  output: Schema.Struct({ names: Schema.Array(Schema.String) }),
});

export const {
  contract: admitParticipant,
  describe: describeAdmitParticipant,
} = refused({
  title: "Let someone in (not offered)",
  ...asksLater(
    "google-meet::participants::admit",
    "Lets in people who ask to join a call the account hosts: those named, or everyone waiting."
  ),
  input: Schema.Struct({
    account,
    conference_id: ConferenceId,
    names: Schema.optionalKey(
      Schema.Array(Schema.String).annotate({
        description:
          "The names shown for those waiting; everyone when left out.",
      })
    ),
  }),
  line: admitLine,
  output: Schema.Struct({ admitted: Schema.Int }),
});

export const {
  contract: removeParticipant,
  describe: describeRemoveParticipant,
} = refused({
  title: "Remove someone from a call (not offered)",
  ...asksLater(
    "google-meet::participants::remove",
    "Removes someone from a call the account hosts, without blocking them: they may come back."
  ),
  input: Schema.Struct({
    account,
    conference_id: ConferenceId,
    participant_id: ParticipantId,
  }),
  line: removeLine,
  output: Schema.Struct({ participant_id: Schema.String }),
});

export const { contract: muteParticipant, describe: describeMuteParticipant } =
  refused({
    title: "Mute someone (not offered)",
    ...asksLater(
      "google-meet::participants::mute",
      "Mutes someone in a call the account hosts, or everyone."
    ),
    input: Schema.Struct({
      account,
      conference_id: ConferenceId,
      participant_id: Schema.optionalKey(
        ParticipantId.annotate({ description: "Everyone when left out." })
      ),
    }),
    line: muteLine,
    output: Schema.Struct({ muted: Schema.Int }),
  });

export const { contract: sendChat, describe: describeSendChat } = refused({
  title: "Write in the meeting chat (not offered)",
  ...asksLater(
    "google-meet::chat::send",
    "Writes a message in a call's chat as the account. With continuous meeting chat, invited people of the organisation read it without being in the call."
  ),
  input: Schema.Struct({
    account,
    conference_id: ConferenceId,
    text: Schema.String.check(Schema.isMinLength(1)),
  }),
  line: chatLine,
  output: Schema.Struct({ sent_at: When }),
});

export const listChat = defineFunction({
  title: "Read the meeting chat (not offered)",
  ...reads,
  ...refusing("Reads a call's chat, oldest first."),
  id: "google-meet::chat::list",
  input: Schema.Struct({
    account,
    conference_id: ConferenceId,
    limit: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 })).annotate(
        {
          description: "Most messages to return, up to 100.",
        }
      )
    ),
    page_token: PageToken,
  }),
  output: Schema.Struct({
    messages: Schema.Array(
      Schema.Struct({
        display_name: Schema.NullOr(Schema.String).annotate({
          description: "The sender's name as the call shows it.",
        }),
        participant_id: Schema.NullOr(Schema.String),
        sent_at: When,
        text: Schema.String,
      })
    ),
    next_page_token: NextPage,
  }),
});

export const { contract: startRecording, describe: describeStartRecording } =
  refused({
    title: "Start recording (not offered)",
    ...asksLater(
      "google-meet::recordings::start",
      "Starts a recording, a transcript or Gemini's notes in a call going on. Ahead of a call, google-meet::spaces::update turns them on for the space, which asks the person too."
    ),
    input: Schema.Struct({
      account,
      conference_id: ConferenceId,
      what: Artifact,
    }),
    line: startLine,
    output: Schema.Struct({ started_at: When, what: Artifact }),
  });

export const { contract: stopRecording, describe: describeStopRecording } =
  refused({
    title: "Stop recording (not offered)",
    ...asksLater(
      "google-meet::recordings::stop",
      "Stops a recording, a transcript or Gemini's notes in a call: the one named, and no other going on beside it."
    ),
    input: Schema.Struct({
      account,
      conference_id: ConferenceId,
      what: Artifact,
    }),
    line: stopLine,
    output: Schema.Struct({ stopped_at: When, what: Artifact }),
  });

export const downloadRecording = defineFunction({
  title: "Download a recording (not offered)",
  ...reads,
  ...refusing(
    "Puts a recording's MP4 into iii's storage worker, where media::transcript and other workers read it."
  ),
  id: "google-meet::recordings::download",
  input: Schema.Struct({
    account,
    conference_id: ConferenceId,
    recording_id: IdOf(
      "A recording's id, as google-meet::recordings::list answers it."
    ),
  }),
  output: Schema.Struct({
    bucket: Schema.String,
    bytes: Schema.Int,
    content_type: Schema.String,
    key: Schema.String,
  }),
});

export const { contract: createPoll, describe: describeCreatePoll } = refused({
  title: "Run a poll (not offered)",
  ...asksLater(
    "google-meet::polls::create",
    "Runs a poll in a call the account hosts, and in its live stream. The host gets a report with names and answers."
  ),
  input: Schema.Struct({
    account,
    conference_id: ConferenceId,
    options: Schema.Array(Schema.String).check(
      Schema.isMinLength(2),
      Schema.isMaxLength(10)
    ),
    question: Schema.String.check(Schema.isMinLength(1)),
  }),
  line: pollLine,
  output: Schema.Struct({ poll_id: Schema.String }),
});

export const {
  contract: setBreakoutRooms,
  describe: describeSetBreakoutRooms,
} = refused({
  title: "Set up breakout rooms (not offered)",
  ...asksLater(
    "google-meet::breakout-rooms::set",
    "Sets up breakout rooms in a call the account hosts, with who is asked to go where: each may stay in the main room."
  ),
  input: Schema.Struct({
    account,
    conference_id: ConferenceId,
    minutes: Schema.optionalKey(
      Schema.Int.check(Schema.isGreaterThan(0)).annotate({
        description: "A timer; none when left out.",
      })
    ),
    rooms: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        participant_ids: Schema.Array(ParticipantId),
      })
    ).check(Schema.isMinLength(1), Schema.isMaxLength(100)),
  }),
  line: roomsLine,
  output: Schema.Struct({ rooms: Schema.Int }),
});

export const { contract: startLiveStream, describe: describeStartLiveStream } =
  refused({
    title: "Start a live stream (not offered)",
    ...asksLater(
      "google-meet::live-streams::start",
      "Starts live streaming a call the account hosts. Viewers may read its chat and write in it, unless the host turned that off."
    ),
    input: Schema.Struct({ account, conference_id: ConferenceId }),
    line: streamLine,
    output: Schema.Struct({
      view_link: Schema.String.annotate({
        description: "Where viewers watch the stream.",
      }),
    }),
  });
