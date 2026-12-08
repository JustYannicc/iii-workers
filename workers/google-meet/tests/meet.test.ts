// The functions on a test worker with a stand-in for connect: what they ask connect to send, and
// what they make of Meet's answers, in the shapes Google documents. No engine, no connect, no
// Google.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Layer } from "effect";
import { call, implement, serve } from "iii-effect";
import { listAccounts } from "signalbox-connect/contracts";
import type { Account } from "signalbox-connect/contracts";
import { withConnect } from "signalbox-connect/testing";
import type { Answer, Sent } from "signalbox-connect/testing";

import {
  batchUpdateMembers,
  createMember,
  createSpace,
  deleteMember,
  endConference,
  getParticipant,
  getRecording,
  getSpace,
  downloadRecording,
  getTranscriptEntry,
  joinConference,
  listConferences,
  listTranscriptEntries,
  ServiceRefused,
  updateSpace,
} from "../src/contracts.ts";
import { functions } from "../src/functions.ts";
import { settings } from "../src/settings.ts";

const account = (name: string, services: string[]): Account => ({
  account: name,
  connected_at: "2026-12-01T00:00:00.000Z",
  default: name === "personal",
  identity: { id: name, name: `${name}@example.com` },
  labels: [],
  scopes: [],
  service: "google",
  services,
  sign_in_url: `https://engine.example.com/connect/start?account=${name}`,
  status: "connected",
});

// As connect answers: accounts are kept under their suite, and a filter matches that id.
const accounts = serve(
  implement(listAccounts, (given) =>
    Effect.succeed({
      accounts: [
        account("personal", ["google-meet", "gmail"]),
        account("work", ["google-meet"]),
        account("other", ["drive"]),
      ].filter(
        (each) => given.service === undefined || each.service === given.service
      ),
    })
  )
);

const meet = (
  answer: Answer | ((sent: Sent) => Answer),
  entryTextLimit = 5000
) =>
  withConnect(
    Layer.mergeAll(
      functions.pipe(Layer.provide(settings.of({ entryTextLimit }))),
      accounts
    ),
    answer
  );

const ok = (body: unknown): Answer => ({ body, status: 200 });

await test("listing conferences without an account asks every account with Meet on, and says where to read on", async () => {
  const { run, sent } = meet((request) =>
    ok(
      request.account === "work"
        ? {
            conferenceRecords: [
              {
                endTime: "2026-12-07T10:30:00Z",
                expireTime: "2027-01-06T10:30:00Z",
                name: "conferenceRecords/c-work",
                space: "spaces/s1",
                startTime: "2026-12-07T10:00:00Z",
              },
            ],
            nextPageToken: "p2",
          }
        : {}
    )
  );
  const result = await run(
    call(listConferences, { filter: 'start_time>="2026-12-01T00:00:00Z"' })
  );
  assert.deepEqual(
    sent
      .map((each) => each.account ?? "")
      .toSorted((a, b) => a.localeCompare(b)),
    ["personal", "work"]
  );
  assert.deepEqual(sent[0]?.path, "/v2/conferenceRecords");
  assert.deepEqual(sent[0]?.query, {
    filter: 'start_time>="2026-12-01T00:00:00Z"',
  });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    conferences: [
      {
        account: "work",
        ended_at: "2026-12-07T10:30:00Z",
        expires_at: "2027-01-06T10:30:00Z",
        id: "c-work",
        space_id: "s1",
        started_at: "2026-12-07T10:00:00Z",
      },
    ],
    missed: [],
    next_pages: [{ account: "work", page_token: "p2" }],
  });
});

await test("a page token without its account is refused before anything is sent", async () => {
  const { run, sent } = meet(ok({}));
  const result = await run(call(listConferences, { page_token: "p2" }));
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "PageNeedsAccount"
  );
  assert.deepEqual(sent, []);
});

await test("a participant says how they joined, without leaking other kinds' fields", async () => {
  const { run, sent } = meet(
    ok({
      earliestStartTime: "2026-12-07T10:00:00Z",
      name: "conferenceRecords/c1/participants/p1",
      signedinUser: { displayName: "Ada Example", user: "users/123" },
    })
  );
  const result = await run(
    call(getParticipant, { conference_id: "c1", participant_id: "p1" })
  );
  assert.equal(sent[0]?.path, "/v2/conferenceRecords/c1/participants/p1");
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    display_name: "Ada Example",
    first_joined_at: "2026-12-07T10:00:00Z",
    id: "p1",
    kind: "signed_in",
    last_left_at: null,
    user_id: "123",
  });
});

await test("a recording answers its Drive file, for drive or the media worker to take on", async () => {
  const { run } = meet(
    ok({
      driveDestination: {
        exportUri: "https://drive.google.com/file/d/f1/view",
        file: "f1",
      },
      endTime: "2026-12-07T10:30:00Z",
      name: "conferenceRecords/c1/recordings/r1",
      startTime: "2026-12-07T10:00:00Z",
      state: "FILE_GENERATED",
    })
  );
  const result = await run(
    call(getRecording, { conference_id: "c1", recording_id: "r1" })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    drive_file_id: "f1",
    ended_at: "2026-12-07T10:30:00Z",
    id: "r1",
    play_link: "https://drive.google.com/file/d/f1/view",
    started_at: "2026-12-07T10:00:00Z",
    state: "FILE_GENERATED",
  });
});

await test("transcript entries are cut at the setting and say so", async () => {
  const { run, sent } = meet(
    ok({
      nextPageToken: "e2",
      transcriptEntries: [
        {
          endTime: "2026-12-07T10:00:05Z",
          languageCode: "en-US",
          name: "conferenceRecords/c1/transcripts/t1/entries/e1",
          participant: "conferenceRecords/c1/participants/p1",
          startTime: "2026-12-07T10:00:00Z",
          text: "The plants need water every second day.",
        },
        {
          name: "conferenceRecords/c1/transcripts/t1/entries/e2",
          text: "Fine.",
        },
      ],
    }),
    10
  );
  const result = await run(
    call(listTranscriptEntries, {
      conference_id: "c1",
      limit: 2,
      transcript_id: "t1",
    })
  );
  assert.deepEqual(sent[0], {
    method: "GET",
    path: "/v2/conferenceRecords/c1/transcripts/t1/entries",
    query: { pageSize: "2" },
    service: "google-meet",
  });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.entries, [
    {
      ended_at: "2026-12-07T10:00:05Z",
      id: "e1",
      language: "en-US",
      participant_id: "p1",
      started_at: "2026-12-07T10:00:00Z",
      text: "The plants",
      truncated: true,
    },
    {
      ended_at: null,
      id: "e2",
      language: null,
      participant_id: null,
      started_at: null,
      text: "Fine.",
      truncated: false,
    },
  ]);
  assert.equal(result.success.next_page_token, "e2");
});

const space = {
  config: {
    accessType: "TRUSTED",
    artifactConfig: { recordingConfig: { autoRecordingGeneration: "ON" } },
  },
  meetingCode: "abc-mnop-xyz",
  meetingUri: "https://meet.google.com/abc-mnop-xyz",
  name: "spaces/s1",
};

await test("making a space sends only the settings given, nested as Google wants them", async () => {
  const { run, sent } = meet(ok(space));
  const result = await run(
    call(createSpace, {
      config: { access_type: "TRUSTED", auto_recording: "ON" },
    })
  );
  assert.deepEqual(sent[0]?.body, {
    config: {
      accessType: "TRUSTED",
      artifactConfig: { recordingConfig: { autoRecordingGeneration: "ON" } },
    },
  });
  assert.equal(sent[0]?.method, "POST");
  assert.ok(result._tag === "Success");
  assert.equal(result.success.id, "s1");
  assert.equal(result.success.config.auto_recording, "ON");
  assert.equal(result.success.config.moderation, null);
});

await test("changing a space names exactly the settings given in the update mask", async () => {
  const { run, sent } = meet(ok(space));
  await run(
    call(updateSpace, {
      config: { access_type: "RESTRICTED", chat_restriction: "HOSTS_ONLY" },
      space_id: "s1",
    })
  );
  assert.deepEqual(sent[0], {
    body: {
      config: {
        accessType: "RESTRICTED",
        moderationRestrictions: { chatRestriction: "HOSTS_ONLY" },
      },
    },
    method: "PATCH",
    path: "/v2/spaces/s1",
    query: {
      updateMask:
        "config.accessType,config.moderationRestrictions.chatRestriction",
    },
    service: "google-meet",
  });
});

await test("a space is read by its meeting code too", async () => {
  const { run, sent } = meet(ok(space));
  const result = await run(call(getSpace, { space_id: "abc-mnop-xyz" }));
  assert.equal(sent[0]?.path, "/v2/spaces/abc-mnop-xyz");
  assert.ok(result._tag === "Success");
  assert.equal(
    result.success.meeting_link,
    "https://meet.google.com/abc-mnop-xyz"
  );
});

await test("ending a conference posts to the space's custom method", async () => {
  const { run, sent } = meet(ok({}));
  const result = await run(
    call(endConference, { account: "work", space_id: "s1" })
  );
  assert.deepEqual(sent[0], {
    account: "work",
    body: {},
    method: "POST",
    path: "/v2/spaces/s1:endActiveConference",
    service: "google-meet",
  });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { space_id: "s1" });
});

await test("changing many members sends one request with each member's full name", async () => {
  const { run, sent } = meet(
    ok({
      members: [
        {
          email: "ada@example.com",
          name: "spaces/s1/members/m1",
          role: "COHOST",
        },
      ],
    })
  );
  const result = await run(
    call(batchUpdateMembers, {
      members: [{ member_id: "m1", role: "COHOST" }],
      space_id: "s1",
    })
  );
  assert.deepEqual(sent[0]?.body, {
    requests: [
      {
        member: { name: "spaces/s1/members/m1", role: "COHOST" },
      },
    ],
    updateMask: "role",
  });
  assert.equal(sent[0]?.path, "/v2/spaces/s1/members:batchUpdate");
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.members, [
    { email: "ada@example.com", id: "m1", role: "COHOST", user_id: null },
  ]);
});

await test("removing a member deletes it and says which", async () => {
  const { run, sent } = meet(ok({}));
  const result = await run(
    call(deleteMember, { member_id: "m1", space_id: "s1" })
  );
  assert.equal(sent[0]?.method, "DELETE");
  assert.equal(sent[0]?.path, "/v2/spaces/s1/members/m1");
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { member_id: "m1" });
});

await test("an id that is not an id never becomes part of the address", async () => {
  const { run, sent } = meet(ok({}));
  const results = [
    await run(
      call(getParticipant, { conference_id: "../spaces", participant_id: "p1" })
    ),
    await run(call(getSpace, { space_id: "s1:endActiveConference" })),
    await run(call(deleteMember, { member_id: "m1/..", space_id: "s1" })),
  ];
  assert.deepEqual(
    results.map((each) => each._tag),
    ["Failure", "Failure", "Failure"]
  );
  assert.deepEqual(sent, []);
});

await test("Google's error message reaches the caller", async () => {
  const { run } = meet({
    body: {
      error: {
        code: 403,
        message: "The caller does not have permission",
        status: "PERMISSION_DENIED",
      },
    },
    status: 403,
  });
  const result = await run(call(endConference, { space_id: "s1" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  assert.equal(
    result.failure.message,
    "Google Meet answered HTTP 403: The caller does not have permission"
  );
});

// One conference record, as Meet lists it, for the account named.
const recordIn = (name: string, start: string) => ({
  conferenceRecords: [{ name: `conferenceRecords/${name}`, startTime: start }],
});

await test("conferences from every account are merged newest first", async () => {
  const { run } = meet((request) =>
    ok(
      request.account === "personal"
        ? recordIn("personal", "2026-12-07T09:00:00Z")
        : recordIn("work", "2026-12-07T12:00:00Z")
    )
  );
  const result = await run(call(listConferences, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.conferences.map((each) => each.id),
    ["work", "personal"]
  );
});

await test("changing a space with no setting is refused before anything is sent", async () => {
  const { run, sent } = meet(ok(space));
  const result = await run(call(updateSpace, { config: {}, space_id: "s1" }));
  assert.ok(result._tag === "Failure");
  assert.deepEqual(sent, []);
});

await test("one transcript entry is read under its conference and transcript, and never cut inside a character", async () => {
  const { run, sent } = meet(
    ok({
      name: "conferenceRecords/c1/transcripts/t1/entries/e1",
      text: "ab\u{1F331}cd",
    }),
    3
  );
  const result = await run(
    call(getTranscriptEntry, {
      conference_id: "c1",
      entry_id: "e1",
      transcript_id: "t1",
    })
  );
  assert.equal(
    sent[0]?.path,
    "/v2/conferenceRecords/c1/transcripts/t1/entries/e1"
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.text, "ab");
  assert.equal(result.success.truncated, true);
});

await test("adding a member sends the email and role to the space", async () => {
  const { run, sent } = meet(
    ok({
      email: "bo@example.com",
      name: "spaces/s1/members/m2",
      role: "COHOST",
    })
  );
  const result = await run(
    call(createMember, {
      account: "work",
      email: "bo@example.com",
      role: "COHOST",
      space_id: "s1",
    })
  );
  assert.deepEqual(sent[0], {
    account: "work",
    body: { email: "bo@example.com", role: "COHOST" },
    method: "POST",
    path: "/v2/spaces/s1/members",
    service: "google-meet",
  });
  assert.ok(result._tag === "Success");
  assert.equal(result.success.id, "m2");
});

await test("a space says how to dial in by phone and by SIP", async () => {
  const { run } = meet(
    ok({
      ...space,
      gatewaySipAccess: [
        {
          sipAccessCode: "1234567890123",
          uri: "sip:room-1@example.com",
        },
      ],
      phoneAccess: [
        {
          languageCode: "en-US",
          phoneNumber: "+12025550123",
          pin: "123456789",
          regionCode: "US",
        },
      ],
    })
  );
  const result = await run(call(getSpace, { space_id: "s1" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.phone_access, [
    {
      language: "en-US",
      number: "+12025550123",
      pin: "123456789",
      region: "US",
    },
  ]);
  assert.deepEqual(result.success.sip_access, [
    {
      access_code: "1234567890123",
      uri: "sip:room-1@example.com",
    },
  ]);
});

await test("taking part in a call is not built yet, and says the route planned", async () => {
  const { run, sent } = meet(ok({}));
  const result = await run(
    call(joinConference, { account: "work", space_id: "abc-mnop-xyz" })
  );
  assert.ok(result._tag === "Failure" && result.failure._tag === "NotOffered");
  assert.match(
    result.failure.message,
    /^Google's API does not offer taking part in a call.*planned route: iii's browser worker/u
  );
  assert.deepEqual(sent, []);
});

await test("downloading a recording waits on connect, and says so", async () => {
  const { run, sent } = meet(ok({}));
  const result = await run(
    call(downloadRecording, { conference_id: "c1", recording_id: "r1" })
  );
  assert.ok(result._tag === "Failure" && result.failure._tag === "NotOffered");
  assert.equal(result.failure.why, "needs_connect");
  assert.match(
    result.failure.message,
    /^downloading a recording waits on connect/u
  );
  assert.deepEqual(sent, []);
});
