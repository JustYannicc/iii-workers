// Where each function whose path is a template sends its request, as connect fills the template:
// the exact method, path and query, through connect's stand-in. A custom method such as
// :endActiveConference stays glued to the space's segment.
import assert from "node:assert/strict";

import { listAccounts } from "connect/contracts";
import type { Account } from "connect/contracts";
import { wentTo, withConnect } from "connect/testing";
import { Effect, Layer } from "effect";
import { call, implement, serve } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import {
  batchUpdateMembers,
  createMember,
  deleteMember,
  endConference,
  getConference,
  getMember,
  getParticipant,
  getParticipantSession,
  getRecording,
  getSmartNote,
  getSpace,
  getTranscript,
  getTranscriptEntry,
  listConferences,
  listMembers,
  listParticipantSessions,
  listParticipants,
  listRecordings,
  listSmartNotes,
  listTranscriptEntries,
  listTranscripts,
  updateMember,
  updateSpace,
} from "../src/contracts.ts";
import { functions } from "../src/functions.ts";
import { settings } from "../src/settings.ts";
import { FROM_HARNESS, gated, once } from "./approvals.ts";

// connect::accounts::list as connect answers it: one account with Meet on.
const work: Account = {
  account: "work",
  connected_at: "2026-12-01T00:00:00.000Z",
  default: true,
  identity: { id: "work", name: "work@example.com" },
  labels: [],
  scopes: [],
  service: "google",
  services: ["google-meet"],
  sign_in_url:
    "https://engine.example.com/connect/start?service=google-meet&account=work",
  status: "connected",
};
const accounts = serve(
  implement(listAccounts, () => Effect.succeed({ accounts: [work] }))
);

const served = Layer.mergeAll(
  functions.pipe(Layer.provide(settings.of({ entryTextLimit: 5000 }))),
  accounts
);

// Ids are letters, digits, _ and - (connect/service's Id), so nothing in them needs encoding.
const account = "work";
const conference_id = "conf_1-a";
const space_id = "space_1-a";

/** What the person knows the meeting and its member by, as Google answers them below. */
const onMeeting = { account, meeting_code_now: "abc-mnop-xyz", space_id };
const member = {
  email_now: "ada@example.com",
  member_id: "m_1",
  role_now: "COHOST" as const,
};
const SPACE = "GET /v2/spaces/space_1-a";

// One answer every request that is held to it reads as what it asked for.
const known = {
  activeConference: { conferenceRecord: `conferenceRecords/${conference_id}` },
  config: { accessType: "OPEN" },
  email: "ada@example.com",
  meetingCode: "abc-mnop-xyz",
  name: "spaces/space_1-a",
  role: "COHOST",
  startTime: "2026-12-07T10:00:00Z",
};

// One function's call and the requests it sends, in order.
type Case = readonly [
  name: string,
  effect: Effect.Effect<unknown, unknown, IIIWorker>,
  expected: readonly string[],
];

const cases: readonly Case[] = [
  [
    "listing conferences",
    call(listConferences, {
      account,
      filter: "end_time IS NULL",
      page_token: "a b/c+d",
    }),
    ["GET /v2/conferenceRecords?filter=end_time+IS+NULL&pageToken=a+b%2Fc%2Bd"],
  ],
  [
    "getting a conference",
    call(getConference, { account, conference_id }),
    ["GET /v2/conferenceRecords/conf_1-a"],
  ],
  [
    "listing participants",
    call(listParticipants, {
      account,
      conference_id,
      filter: "latest_end_time IS NULL",
      limit: 10,
    }),
    [
      "GET /v2/conferenceRecords/conf_1-a/participants?filter=latest_end_time+IS+NULL&pageSize=10",
    ],
  ],
  [
    "getting a participant",
    call(getParticipant, { account, conference_id, participant_id: "p_1" }),
    ["GET /v2/conferenceRecords/conf_1-a/participants/p_1"],
  ],
  [
    "listing a participant's sessions",
    call(listParticipantSessions, {
      account,
      conference_id,
      participant_id: "p_1",
    }),
    ["GET /v2/conferenceRecords/conf_1-a/participants/p_1/participantSessions"],
  ],
  [
    "getting a participant's session",
    call(getParticipantSession, {
      account,
      conference_id,
      participant_id: "p_1",
      session_id: "s_1",
    }),
    [
      "GET /v2/conferenceRecords/conf_1-a/participants/p_1/participantSessions/s_1",
    ],
  ],
  [
    "listing recordings",
    call(listRecordings, { account, conference_id }),
    ["GET /v2/conferenceRecords/conf_1-a/recordings"],
  ],
  [
    "getting a recording",
    call(getRecording, { account, conference_id, recording_id: "rec-1" }),
    ["GET /v2/conferenceRecords/conf_1-a/recordings/rec-1"],
  ],
  [
    "listing transcripts",
    call(listTranscripts, { account, conference_id }),
    ["GET /v2/conferenceRecords/conf_1-a/transcripts"],
  ],
  [
    "getting a transcript",
    call(getTranscript, { account, conference_id, transcript_id: "t_1" }),
    ["GET /v2/conferenceRecords/conf_1-a/transcripts/t_1"],
  ],
  [
    "listing transcript entries",
    call(listTranscriptEntries, {
      account,
      conference_id,
      page_token: "next",
      transcript_id: "t_1",
    }),
    [
      "GET /v2/conferenceRecords/conf_1-a/transcripts/t_1/entries?pageToken=next",
    ],
  ],
  [
    "getting a transcript entry",
    call(getTranscriptEntry, {
      account,
      conference_id,
      entry_id: "e_1",
      transcript_id: "t_1",
    }),
    ["GET /v2/conferenceRecords/conf_1-a/transcripts/t_1/entries/e_1"],
  ],
  [
    "listing smart notes",
    call(listSmartNotes, { account, conference_id }),
    ["GET /v2/conferenceRecords/conf_1-a/smartNotes"],
  ],
  [
    "getting a smart note",
    call(getSmartNote, { account, conference_id, smart_note_id: "n_1" }),
    ["GET /v2/conferenceRecords/conf_1-a/smartNotes/n_1"],
  ],
  [
    "getting a space by its meeting code",
    call(getSpace, { account, space_id: "abc-mnop-xyz" }),
    ["GET /v2/spaces/abc-mnop-xyz"],
  ],
  [
    "updating a space",
    once(updateSpace, {
      ...onMeeting,
      config: { access_type: "RESTRICTED" },
      config_now: { access_type: "OPEN" },
    }),
    [SPACE, "PATCH /v2/spaces/space_1-a?updateMask=config.accessType"],
  ],
  [
    "ending a space's conference",
    once(endConference, {
      ...onMeeting,
      conference_id,
      started_now: "2026-12-07T10:00:00Z",
    }),
    [
      SPACE,
      "GET /v2/conferenceRecords/conf_1-a",
      "POST /v2/spaces/space_1-a:endActiveConference",
    ],
  ],
  [
    "listing members",
    call(listMembers, { account, space_id }),
    ["GET /v2/spaces/space_1-a/members"],
  ],
  [
    "getting a member",
    call(getMember, { account, member_id: "m_1", space_id }),
    ["GET /v2/spaces/space_1-a/members/m_1"],
  ],
  [
    "adding a member",
    once(createMember, { ...onMeeting, email: "a.b+c@example.com" }),
    [SPACE, "POST /v2/spaces/space_1-a/members"],
  ],
  [
    "changing a member's role",
    once(updateMember, { ...onMeeting, ...member, role: "ROLE_UNSPECIFIED" }),
    [
      SPACE,
      "GET /v2/spaces/space_1-a/members/m_1",
      "PATCH /v2/spaces/space_1-a/members/m_1?updateMask=role",
    ],
  ],
  [
    "changing members' roles at once",
    once(batchUpdateMembers, {
      ...onMeeting,
      members: [{ ...member, role: "ROLE_UNSPECIFIED" }],
    }),
    [
      SPACE,
      "GET /v2/spaces/space_1-a/members/m_1",
      "POST /v2/spaces/space_1-a/members:batchUpdate",
    ],
  ],
  [
    "removing a member",
    once(deleteMember, { ...onMeeting, ...member }),
    [
      SPACE,
      "GET /v2/spaces/space_1-a/members/m_1",
      "DELETE /v2/spaces/space_1-a/members/m_1",
    ],
  ],
];

for (const [name, effect, expected] of cases) {
  test(`${name} sends ${expected.join(", ")}`, async () => {
    const { run, sent } = withConnect(
      Layer.mergeAll(served, gated),
      { body: known, status: 200 },
      FROM_HARNESS
    );
    await run(effect);
    assert.deepEqual(sent.map(wentTo), expected);
  });
}
