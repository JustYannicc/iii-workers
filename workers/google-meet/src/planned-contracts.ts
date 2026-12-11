// What a person can do in Google Meet that no route reaches yet: mostly what happens inside a
// call, which the Meet REST API does not reach. Each has its contract already, with the input
// and output it will keep, so a caller's code does not change the day its route is built; today
// it fails with NotOffered, naming what is missing and the route planned.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";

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

const refusing = (description: string) => ({
  description: `${description} Not built yet: fails with NotOffered, which names the planned route.`,
  error: Schema.Union([Failure, NotOffered]),
});

const ParticipantId = IdOf(
  "A participant's id, as google-meet::participants::list answers it."
);
const Artifact = Schema.Literals(["recording", "transcript", "smart_notes"]);
const When = Schema.String.annotate({ description: "An RFC 3339 time." });

export const joinConference = defineFunction({
  ...writes,
  ...refusing(
    "Joins a call as the account, with the microphone and camera on or off, to be heard, seen, share a screen, raise a hand, react or read captions."
  ),
  id: "google-meet::conferences::join",
  input: Schema.Struct({
    account,
    camera: Schema.optionalKey(Schema.Boolean),
    microphone: Schema.optionalKey(Schema.Boolean),
    space_id: SpaceIdOrCode,
  }),
  output: Schema.Struct({ conference_id: Schema.String }),
});

export const leaveConference = defineFunction({
  ...writes,
  ...refusing("Leaves a call the account joined."),
  id: "google-meet::conferences::leave",
  input: Schema.Struct({ account, conference_id: ConferenceId }),
  output: Schema.Struct({ conference_id: Schema.String }),
});

export const listWaiting = defineFunction({
  ...reads,
  ...refusing(
    "Lists the people asking to join a call the account hosts, by the names they show."
  ),
  id: "google-meet::participants::waiting",
  input: Schema.Struct({ account, conference_id: ConferenceId }),
  output: Schema.Struct({ names: Schema.Array(Schema.String) }),
});

export const admitParticipant = defineFunction({
  ...writes,
  ...refusing(
    "Lets in people who ask to join a call the account hosts: those named, or everyone waiting."
  ),
  id: "google-meet::participants::admit",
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
  output: Schema.Struct({ admitted: Schema.Int }),
});

export const removeParticipant = defineFunction({
  ...writes,
  ...refusing("Removes someone from a call the account hosts."),
  id: "google-meet::participants::remove",
  input: Schema.Struct({
    account,
    conference_id: ConferenceId,
    participant_id: ParticipantId,
  }),
  output: Schema.Struct({ participant_id: Schema.String }),
});

export const muteParticipant = defineFunction({
  ...writes,
  ...refusing("Mutes someone in a call the account hosts, or everyone."),
  id: "google-meet::participants::mute",
  input: Schema.Struct({
    account,
    conference_id: ConferenceId,
    participant_id: Schema.optionalKey(
      ParticipantId.annotate({ description: "Everyone when left out." })
    ),
  }),
  output: Schema.Struct({ muted: Schema.Int }),
});

export const sendChat = defineFunction({
  ...writes,
  ...refusing("Writes a message in a call's chat as the account."),
  id: "google-meet::chat::send",
  input: Schema.Struct({
    account,
    conference_id: ConferenceId,
    text: Schema.String.check(Schema.isMinLength(1)),
  }),
  output: Schema.Struct({ sent_at: When }),
});

export const listChat = defineFunction({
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

export const startRecording = defineFunction({
  ...writes,
  ...refusing(
    "Starts a recording, a transcript or Gemini's notes in a call going on. Ahead of a call, google-meet::spaces::update turns them on for the space."
  ),
  id: "google-meet::recordings::start",
  input: Schema.Struct({
    account,
    conference_id: ConferenceId,
    what: Artifact,
  }),
  output: Schema.Struct({ started_at: When, what: Artifact }),
});

export const stopRecording = defineFunction({
  ...writes,
  ...refusing("Stops a recording, a transcript or Gemini's notes in a call."),
  id: "google-meet::recordings::stop",
  input: Schema.Struct({
    account,
    conference_id: ConferenceId,
    what: Artifact,
  }),
  output: Schema.Struct({ stopped_at: When, what: Artifact }),
});

export const downloadRecording = defineFunction({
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

export const createPoll = defineFunction({
  ...writes,
  ...refusing("Runs a poll in a call the account hosts."),
  id: "google-meet::polls::create",
  input: Schema.Struct({
    account,
    conference_id: ConferenceId,
    options: Schema.Array(Schema.String).check(
      Schema.isMinLength(2),
      Schema.isMaxLength(10)
    ),
    question: Schema.String.check(Schema.isMinLength(1)),
  }),
  output: Schema.Struct({ poll_id: Schema.String }),
});

export const setBreakoutRooms = defineFunction({
  ...writes,
  ...refusing(
    "Sets up breakout rooms in a call the account hosts, with who goes where."
  ),
  id: "google-meet::breakout-rooms::set",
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
  output: Schema.Struct({ rooms: Schema.Int }),
});

export const startLiveStream = defineFunction({
  ...writes,
  ...refusing("Starts live streaming a call the account hosts."),
  id: "google-meet::live-streams::start",
  input: Schema.Struct({ account, conference_id: ConferenceId }),
  output: Schema.Struct({
    view_link: Schema.String.annotate({
      description: "Where viewers watch the stream.",
    }),
  }),
});
