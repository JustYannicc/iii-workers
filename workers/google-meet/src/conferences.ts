// Conferences, participants and their sessions: one GET each, shaped into the function's output.
// google-meet::conferences::list asks every account when none is named.
import { Effect } from "effect";
import { everyAccount } from "google-suite";
import { implement } from "iii-effect";

import {
  getConference,
  getParticipant,
  getParticipantSession,
  listConferences,
  listParticipants,
  listParticipantSessions,
  PageNeedsAccount,
} from "./contracts.ts";
import {
  conferenceOf,
  GoogleConference,
  GoogleParticipant,
  GoogleParticipantSession,
  participantOf,
  participantSessionOf,
} from "./google.ts";
import { below, getOne, getPage, note, paths } from "./request.ts";

export const listConferencesLive = implement(listConferences, (input) =>
  Effect.gen(function* list() {
    // A token is one account's; sent to every account it would read the wrong pages.
    if (input.page_token !== undefined && input.account === undefined) {
      return yield* new PageNeedsAccount();
    }
    const { missed, results } = yield* everyAccount(
      "google-meet",
      input.account,
      (account) =>
        getPage(
          { ...input, account },
          { path: "/v2/conferenceRecords" },
          "conferenceRecords",
          GoogleConference
        )
    );
    // Each account answers newest first; merged, they are put in that order again.
    const conferences = results
      .flatMap(({ account, value }) =>
        value.items.map((record) => ({ ...conferenceOf(record), account }))
      )
      .toSorted((a, b) => b.started_at.localeCompare(a.started_at));
    yield* note({ count: conferences.length });
    return {
      conferences,
      missed,
      next_pages: results.flatMap(({ account, value }) =>
        value.next_page_token === null
          ? []
          : [{ account, page_token: value.next_page_token }]
      ),
    };
  })
);

export const getConferenceLive = implement(
  getConference,
  ({ account, conference_id }) =>
    note({ conference: conference_id }).pipe(
      Effect.andThen(
        getOne(account, paths.conference(conference_id), GoogleConference)
      ),
      Effect.map(conferenceOf)
    )
);

export const listParticipantsLive = implement(listParticipants, (input) =>
  note({ conference: input.conference_id }).pipe(
    Effect.andThen(
      getPage(
        input,
        below(paths.conference(input.conference_id), "/participants"),
        "participants",
        GoogleParticipant
      )
    ),
    Effect.map(({ items, next_page_token }) => ({
      next_page_token,
      participants: items.map(participantOf),
    }))
  )
);

export const getParticipantLive = implement(
  getParticipant,
  ({ account, conference_id, participant_id }) =>
    note({ conference: conference_id, participant: participant_id }).pipe(
      Effect.andThen(
        getOne(
          account,
          paths.participant(conference_id, participant_id),
          GoogleParticipant
        )
      ),
      Effect.map(participantOf)
    )
);

export const listParticipantSessionsLive = implement(
  listParticipantSessions,
  (input) =>
    note({
      conference: input.conference_id,
      participant: input.participant_id,
    }).pipe(
      Effect.andThen(
        getPage(
          input,
          below(
            paths.participant(input.conference_id, input.participant_id),
            "/participantSessions"
          ),
          "participantSessions",
          GoogleParticipantSession
        )
      ),
      Effect.map(({ items, next_page_token }) => ({
        next_page_token,
        sessions: items.map(participantSessionOf),
      }))
    )
);

export const getParticipantSessionLive = implement(
  getParticipantSession,
  ({ account, conference_id, participant_id, session_id }) =>
    note({ conference: conference_id, participant: participant_id }).pipe(
      Effect.andThen(
        getOne(
          account,
          below(
            paths.participant(conference_id, participant_id),
            "/participantSessions/{session_id}",
            { session_id }
          ),
          GoogleParticipantSession
        )
      ),
      Effect.map(participantSessionOf)
    )
);
