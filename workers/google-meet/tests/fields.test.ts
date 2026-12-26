// Every field a call that asks can give is in the line the person reads: each contract's input is
// gone through field by field, those inside its lists and objects too, so a new field fails here
// until the line says it.
import assert from "node:assert/strict";

import { refusedWhenLong } from "google-suite/testing";
import type { FunctionSpec } from "iii-effect/contract";
import { unshownFields } from "person-approval/testing";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";
import { lineOf } from "./approvals.ts";

interface Case {
  readonly id: string;
  readonly problems: () => Promise<readonly string[]>;
}

/** A change of `plain` for every field of a contract: each has a line of its own, beside long texts too. */
const fields = <I extends object, O, E>(
  contract: FunctionSpec<I, O, E>,
  describe: FunctionSpec<
    { readonly arguments: I },
    { readonly summary: string },
    never
  >,
  plain: I,
  crowd: Partial<I>,
  samples: { readonly [K in keyof I]-?: readonly Partial<I>[] },
  held: Readonly<Record<string, string>> = {}
): Case => ({
  id: contract.id,
  problems: async () => {
    const ids: Readonly<Record<string, string>> = Object.fromEntries(
      Object.entries<readonly Partial<I>[]>(samples).flatMap(
        ([name, changes]) =>
          changes.length === 0 ? [[name, "held against Google"]] : []
      )
    );
    const changes = Object.values<readonly Partial<I>[]>(samples).flat();
    const problems = await unshownFields({
      contract,
      crowd,
      held: { ...ids, ...held },
      lineOf: async (input) => await lineOf(describe, input),
      plain,
      samples: changes,
    });
    return [
      ...problems,
      ...refusedWhenLong(contract, plain, crowd, changes).map(
        (change) => `refused beside long texts: ${JSON.stringify(change)}`
      ),
    ];
  },
});

const account = [{ account: "work" }];
const onMeeting = {
  account,
  meeting_code_now: [{ meeting_code_now: "xyz-mnop-abc" }],
  // The meeting's id says nothing to a person, who knows it by the code its link ends with.
  space_id: [],
};
const meeting = { meeting_code_now: "abc-mnop-xyz", space_id: "s1" };
const member = {
  email_now: "bo@example.com",
  member_id: "m1",
  role_now: null,
};
const LONG = `${"long.".repeat(12)}@example.com`;
/** Every value of every setting. */
const settings = [
  { access_type: "OPEN" },
  { access_type: "TRUSTED" },
  { access_type: "RESTRICTED" },
  { attendance_report: "GENERATE_REPORT" },
  { attendance_report: "DO_NOT_GENERATE" },
  { auto_recording: "ON" },
  { auto_recording: "OFF" },
  { auto_smart_notes: "ON" },
  { auto_smart_notes: "OFF" },
  { auto_transcription: "ON" },
  { auto_transcription: "OFF" },
  { chat_restriction: "HOSTS_ONLY" },
  { chat_restriction: "NO_RESTRICTION" },
  { default_join_as_viewer: "ON" },
  { default_join_as_viewer: "OFF" },
  { entry_point_access: "ALL" },
  { entry_point_access: "CREATOR_APP_ONLY" },
  { moderation: "ON" },
  { present_restriction: "HOSTS_ONLY" },
  { present_restriction: "NO_RESTRICTION" },
  { reaction_restriction: "HOSTS_ONLY" },
  { reaction_restriction: "NO_RESTRICTION" },
] as const;
/** Of two values the call says one and the meeting has the other, so neither changes alone. */
const ONE_OR_THE_OTHER = Object.fromEntries(
  settings.flatMap((setting) =>
    Object.keys(setting).flatMap((name) =>
      name === "access_type"
        ? []
        : ["config", "config_now"].map((of) => [
            `${of}.${name}`,
            "the call says one of two, the meeting has the other",
          ])
    )
  )
);
const RESET = {
  chat_restriction: "HOSTS_ONLY",
  default_join_as_viewer: "ON",
  present_restriction: "HOSTS_ONLY",
  reaction_restriction: "HOSTS_ONLY",
} as const;
const call = [{ conference_id: "c2" }];
const participant = [{ participant_id: "p2" }];
const what = [
  { what: "transcript" as const },
  { what: "smart_notes" as const },
];

const cases: readonly Case[] = [
  fields(
    contracts.createAnySpace,
    contracts.describeCreateAnySpace,
    { config: { access_type: "TRUSTED", chat_restriction: "HOSTS_ONLY" } },
    { config: { ...RESET, access_type: "TRUSTED", auto_recording: "ON" } },
    {
      account,
      config: [
        // Left out and OFF are the same call: a new meeting is made with these off.
        ...settings.flatMap((config) =>
          Object.entries(config).some(
            ([name, value]) => name.startsWith("auto_") && value === "OFF"
          )
            ? []
            : [{ config }]
        ),
        { config: { moderation: "OFF" } },
        ...(
          ["auto_recording", "auto_smart_notes", "auto_transcription"] as const
        ).map((name) => ({
          config: { access_type: "TRUSTED" as const, [name]: "ON" },
        })),
      ],
    }
  ),
  fields(
    contracts.updateSpace,
    contracts.describeUpdateSpace,
    {
      ...meeting,
      config: { auto_recording: "ON", moderation: "ON" },
      config_now: { auto_recording: "OFF", moderation: "OFF" },
    },
    {},
    {
      ...onMeeting,
      config: settings.flatMap((config) =>
        settings.flatMap((config_now) =>
          config !== config_now &&
          Object.keys(config)[0] === Object.keys(config_now)[0]
            ? [{ config, config_now }]
            : []
        )
      ),
      config_now: [
        // Turning host controls on brings back each of the limits, said or not.
        {
          config: { moderation: "ON" },
          config_now: { ...RESET, moderation: "OFF" },
        },
        {
          config: { moderation: "ON" },
          config_now: { chat_restriction: "HOSTS_ONLY", moderation: "OFF" },
        },
        {
          config: { moderation: "OFF" },
          config_now: { ...RESET, moderation: "ON" },
        },
        {
          config: { moderation: "OFF" },
          config_now: {
            ...RESET,
            chat_restriction: "NO_RESTRICTION",
            moderation: "ON",
          },
        },
      ],
    },
    ONE_OR_THE_OTHER
  ),
  fields(
    contracts.endConference,
    contracts.describeEndConference,
    { ...meeting, conference_id: "c1", started_now: "2026-12-07T10:00:00Z" },
    {},
    {
      ...onMeeting,
      // The call is known by when it began.
      conference_id: [],
      started_now: [{ started_now: "2026-12-07T11:00:00Z" }],
    }
  ),
  fields(
    contracts.createMember,
    contracts.describeCreateMember,
    { ...meeting, email: "bo@example.com" },
    { email: LONG },
    {
      ...onMeeting,
      email: [{ email: "cy@example.com" }],
      role: [{ role: "COHOST" }, { role: "ROLE_UNSPECIFIED" }],
    }
  ),
  fields(
    contracts.updateMember,
    contracts.describeUpdateMember,
    { ...meeting, ...member, role: "COHOST" },
    { email_now: LONG },
    {
      ...onMeeting,
      email_now: [{ email_now: "cy@example.com" }],
      // A member is known by their address.
      member_id: [],
      // It changes from role_now, which is the other one.
      role: [],
      role_now: [{ role: "ROLE_UNSPECIFIED", role_now: "COHOST" }],
    }
  ),
  fields(
    contracts.batchUpdateMembers,
    contracts.describeBatchUpdateMembers,
    { ...meeting, members: [{ ...member, role: "COHOST" }] },
    {},
    {
      ...onMeeting,
      members: [
        {
          members: [{ ...member, email_now: "cy@example.com", role: "COHOST" }],
        },
        {
          members: [
            { ...member, role: "ROLE_UNSPECIFIED", role_now: "COHOST" },
          ],
        },
        {
          members: [
            { ...member, role: "COHOST" },
            {
              ...member,
              email_now: "cy@example.com",
              member_id: "m2",
              role: "COHOST",
            },
          ],
        },
      ],
    },
    {
      "members[].member_id": "a member is known by their address",
      "members[].role": "it changes from role_now",
    }
  ),
  fields(
    contracts.deleteMember,
    contracts.describeDeleteMember,
    { ...meeting, ...member },
    { email_now: LONG },
    {
      ...onMeeting,
      email_now: [{ email_now: "cy@example.com" }],
      member_id: [],
      role_now: [{ role_now: "COHOST" }],
    }
  ),
  fields(
    contracts.joinConference,
    contracts.describeJoinConference,
    { space_id: "abc-mnop-xyz" },
    {},
    {
      account,
      camera: [{ camera: true }, { camera: false }],
      microphone: [{ microphone: true }, { microphone: false }],
      space_id: [{ space_id: "s2" }],
    }
  ),
  fields(
    contracts.admitParticipant,
    contracts.describeAdmitParticipant,
    { conference_id: "c1" },
    { names: Array.from({ length: 8 }, (_, at) => `Guest number ${at}`) },
    {
      account,
      conference_id: call,
      names: [{ names: ["Bo"] }, { names: ["Bo", "Cy"] }, { names: [] }],
    }
  ),
  fields(
    contracts.removeParticipant,
    contracts.describeRemoveParticipant,
    { conference_id: "c1", participant_id: "p1" },
    {},
    { account, conference_id: call, participant_id: participant }
  ),
  fields(
    contracts.muteParticipant,
    contracts.describeMuteParticipant,
    { conference_id: "c1" },
    {},
    { account, conference_id: call, participant_id: participant }
  ),
  fields(
    contracts.sendChat,
    contracts.describeSendChat,
    { conference_id: "c1", text: "Hello" },
    { text: "Hello ".repeat(60) },
    { account, conference_id: call, text: [{ text: "Bye" }] }
  ),
  fields(
    contracts.startRecording,
    contracts.describeStartRecording,
    { conference_id: "c1", what: "recording" },
    {},
    { account, conference_id: call, what }
  ),
  fields(
    contracts.stopRecording,
    contracts.describeStopRecording,
    { conference_id: "c1", what: "recording" },
    {},
    { account, conference_id: call, what }
  ),
  fields(
    contracts.createPoll,
    contracts.describeCreatePoll,
    { conference_id: "c1", options: ["Yes", "No"], question: "Tuesday?" },
    { question: "Tuesday ".repeat(40) },
    {
      account,
      conference_id: call,
      options: [{ options: ["Yes", "Never"] }],
      question: [{ question: "Friday?" }],
    }
  ),
  fields(
    contracts.setBreakoutRooms,
    contracts.describeSetBreakoutRooms,
    {
      conference_id: "c1",
      rooms: [{ name: "One", participant_ids: ["p1"] }],
    },
    {},
    {
      account,
      conference_id: call,
      minutes: [{ minutes: 5 }],
      rooms: [
        { rooms: [{ name: "Two", participant_ids: ["p1"] }] },
        { rooms: [{ name: "One", participant_ids: ["p2"] }] },
        { rooms: [{ name: "One", participant_ids: [] }] },
      ],
    }
  ),
  fields(
    contracts.startLiveStream,
    contracts.describeStartLiveStream,
    { conference_id: "c1" },
    {},
    { account, conference_id: call }
  ),
];

test("every function that asks the person is gone through here", () => {
  const asking = Object.values(contracts).flatMap((each) =>
    "approvalDescribe" in each && each.approvalDescribe !== undefined
      ? [each.id]
      : []
  );
  assert.deepEqual(
    [...new Set(cases.map(({ id }) => id))].toSorted(),
    asking.toSorted()
  );
});

for (const [at, { id, problems }] of cases.entries()) {
  test(`${id} (${at + 1}): every field is in its line`, async () => {
    assert.deepEqual(await problems(), []);
  });
}
