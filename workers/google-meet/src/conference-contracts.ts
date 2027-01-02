// Conferences and who took part: each time people met in a space, the participants, and when
// each of them was in the call. All read; nothing here changes anything in Meet.
import { Schema } from "effect";
import { Missed, reads } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import {
  account,
  Conference,
  ConferenceId,
  Failure,
  IdOf,
  Limit,
  NextPage,
  PageToken,
  Participant,
  ParticipantSession,
} from "./shared.ts";

/** A page_token was given without the account whose page it is. */
export class PageNeedsAccount extends Schema.TaggedError<PageNeedsAccount>()(
  "PageNeedsAccount",
  {}
) {
  // oxlint-disable-next-line class-methods-use-this -- the same words for every such call.
  override get message() {
    return "A page_token belongs to one account: pass the account it came with.";
  }
}

const ParticipantId = IdOf(
  "A participant's id, as google-meet::participants::list answers it."
);

export const listConferences = defineFunction({
  title: "List past meetings",
  ...reads,
  description:
    "Lists conferences: each time people met in a Meet space, newest first, while Google keeps them (30 days after they end). Without account, asks every connected Google account with Meet on: limit is then per account, and the answers are merged newest first.",
  error: Schema.Union([Failure, PageNeedsAccount]),
  id: "google-meet::conferences::list",
  input: Schema.Struct({
    account,
    filter: Schema.optionalKey(
      Schema.String.annotate({
        description:
          'Meet\'s own filter, on space.meeting_code, space.name, start_time and end_time, such as start_time>="2026-12-01T00:00:00Z" or space.meeting_code = "abc-mnop-xyz".',
      })
    ),
    limit: Limit(100),
    page_token: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "A page_token from next_pages, with its account and the same filter as before.",
      })
    ),
  }),
  output: Schema.Struct({
    conferences: Schema.Array(
      Schema.Struct({ ...Conference.fields, account: Schema.String })
    ),
    missed: Schema.Array(Missed).annotate({
      description: "Accounts that could not be asked, and why.",
    }),
    next_pages: Schema.Array(
      Schema.Struct({ account: Schema.String, page_token: Schema.String })
    ).annotate({
      description:
        "Accounts with more conferences: pass the account and its page_token to read on.",
    }),
  }),
});

export const getConference = defineFunction({
  title: "Show a past meeting",
  ...reads,
  description: "Reads one conference: its space, when it started and ended.",
  error: Failure,
  id: "google-meet::conferences::get",
  input: Schema.Struct({ account, conference_id: ConferenceId }),
  output: Conference,
});

export const listParticipants = defineFunction({
  title: "List who took part",
  ...reads,
  description:
    "Lists who took part in a conference, last to join first: their name in the call, and when they first joined and last left.",
  error: Failure,
  id: "google-meet::participants::list",
  input: Schema.Struct({
    account,
    conference_id: ConferenceId,
    filter: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Meet's own filter, on earliest_start_time and latest_end_time, such as latest_end_time IS NULL for those still in the call.",
      })
    ),
    limit: Limit(250),
    page_token: PageToken,
  }),
  output: Schema.Struct({
    next_page_token: NextPage,
    participants: Schema.Array(Participant),
  }),
});

export const getParticipant = defineFunction({
  title: "Show someone who took part",
  ...reads,
  description: "Reads one participant of a conference.",
  error: Failure,
  id: "google-meet::participants::get",
  input: Schema.Struct({
    account,
    conference_id: ConferenceId,
    participant_id: ParticipantId,
  }),
  output: Participant,
});

export const listParticipantSessions = defineFunction({
  title: "List when someone joined and left",
  ...reads,
  description:
    "Lists each time one participant joined and left a conference, latest first.",
  error: Failure,
  id: "google-meet::participant-sessions::list",
  input: Schema.Struct({
    account,
    conference_id: ConferenceId,
    filter: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Meet's own filter, on start_time and end_time, such as end_time IS NULL for the session going on.",
      })
    ),
    limit: Limit(250),
    page_token: PageToken,
    participant_id: ParticipantId,
  }),
  output: Schema.Struct({
    next_page_token: NextPage,
    sessions: Schema.Array(ParticipantSession),
  }),
});

export const getParticipantSession = defineFunction({
  title: "Show one time someone joined",
  ...reads,
  description: "Reads one time a participant joined and left a conference.",
  error: Failure,
  id: "google-meet::participant-sessions::get",
  input: Schema.Struct({
    account,
    conference_id: ConferenceId,
    participant_id: ParticipantId,
    session_id: IdOf(
      "A session's id, as google-meet::participant-sessions::list answers it."
    ),
  }),
  output: ParticipantSession,
});
