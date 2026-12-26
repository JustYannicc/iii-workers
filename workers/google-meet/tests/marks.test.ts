// What runs, what asks and what is refused: nothing is sent without the person's approval of
// exactly that call, nothing is changed when the meeting, a setting or a member is not what they
// read, and what Google leaves out is never read as off.
import assert from "node:assert/strict";

import type { Sent } from "connect/testing";
import { Effect } from "effect";
import { CallFailed, eventText, waitFor } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { test } from "vitest";

import {
  AsksFirst,
  batchUpdateMembers,
  createAnySpace,
  createMember,
  createSpace,
  deleteMember,
  describeBatchUpdateMembers,
  describeCreateAnySpace,
  describeCreateMember,
  describeDeleteMember,
  describeEndConference,
  describeUpdateMember,
  describeUpdateSpace,
  endConference,
  getMember,
  getSpace,
  leaveConference,
  listMembers,
  NeedsPersonApproval,
  NotOffered,
  NotWhatWasApproved,
  RecordsByItself,
  sendChat,
  updateMember,
  updateSpace,
} from "../src/contracts.ts";
import { allowed, denied, lineOf, runs, untyped } from "./approvals.ts";
import type { Route } from "./approvals.ts";

const SPACE = {
  activeConference: { conferenceRecord: "conferenceRecords/c1" },
  config: {
    accessType: "RESTRICTED",
    artifactConfig: { recordingConfig: { autoRecordingGeneration: "OFF" } },
    moderation: "ON",
    moderationRestrictions: {
      chatRestriction: "HOSTS_ONLY",
      defaultJoinAsViewerType: "OFF",
      presentRestriction: "HOSTS_ONLY",
      reactionRestriction: "NO_RESTRICTION",
    },
  },
  meetingCode: "abc-mnop-xyz",
  meetingUri: "https://meet.google.com/abc-mnop-xyz",
  name: "spaces/s1",
};
const BO = {
  email: "bo@example.com",
  name: "spaces/s1/members/m1",
  role: "ROLE_UNSPECIFIED",
};
const CY = {
  email: "Cy@example.com",
  name: "spaces/s1/members/m2",
  role: "COHOST",
};
const CALL = {
  name: "conferenceRecords/c1",
  space: "spaces/s1",
  startTime: "2026-12-07T10:00:00Z",
};

interface World {
  readonly call?: Route;
  readonly member?: Route;
  readonly space?: Route;
}

/** Google with this meeting, its call and its two members. */
const there =
  ({
    call = () => CALL,
    member = ({ path }) => (path.endsWith("/m2") ? CY : BO),
    space = () => SPACE,
  }: World = {}): Route =>
  (asked) => {
    if (asked.path.startsWith("/v2/conferenceRecords/")) {
      return call(asked);
    }
    if (asked.path.endsWith("/members:batchUpdate")) {
      return { members: [BO, CY] };
    }
    return asked.path.includes("/members") ? member(asked) : space(asked);
  };

const meeting = {
  account: "work",
  meeting_code_now: "abc-mnop-xyz",
  space_id: "s1",
};
const bo = {
  email_now: "bo@example.com",
  member_id: "m1",
  role_now: null,
};
const cy = {
  email_now: "cy@example.com",
  member_id: "m2",
  role_now: "COHOST" as const,
};

interface Case {
  readonly approved: () => ReturnType<typeof allowed>;
  readonly body: Sent["body"];
  /** The one change sent, as `METHOD path`. */
  readonly change: string;
  readonly denied: () => ReturnType<typeof denied>;
  readonly elsewhere: () => ReturnType<typeof allowed>;
  readonly id: string;
  readonly line: string;
  readonly read: () => Promise<string>;
}

const otherwise = there({
  space: () => ({ ...SPACE, meetingCode: "xyz-secret-abc" }),
});

const asking = <I, O, E extends Error & { readonly _tag: string }>(
  contract: FunctionSpec<I, O, E>,
  describe: FunctionSpec<
    { readonly arguments: I },
    { readonly summary: string },
    never
  >,
  input: I,
  change: string,
  body: Sent["body"],
  line: string
): Case => ({
  approved: async () => await allowed(contract, input, there()),
  body,
  change,
  denied: async () => await denied(contract, input, there()),
  elsewhere: async () => await allowed(contract, input, otherwise),
  id: contract.id,
  line,
  read: async () => await lineOf(describe, input),
});

const cases: readonly Case[] = [
  asking(
    updateSpace,
    describeUpdateSpace,
    {
      ...meeting,
      config: { access_type: "OPEN", auto_recording: "ON" },
      config_now: { access_type: "RESTRICTED", auto_recording: "OFF" },
    },
    "PATCH /v2/spaces/s1",
    {
      config: {
        accessType: "OPEN",
        artifactConfig: { recordingConfig: { autoRecordingGeneration: "ON" } },
      },
    },
    'Change Meet "abc-mnop-xyz": ANYONE joins (now only invited), RECORDED. Records ALL; guests may get files. As account "work"'
  ),
  asking(
    endConference,
    describeEndConference,
    { ...meeting, conference_id: "c1", started_now: "2026-12-07T10:00:00Z" },
    "POST /v2/spaces/s1:endActiveConference",
    {},
    'END the call in the meeting "abc-mnop-xyz", going on since 2026-12-07 10:00 UTC, for everyone in it. As account "work"'
  ),
  asking(
    createMember,
    describeCreateMember,
    { ...meeting, email: "di@example.com", role: "COHOST" },
    "POST /v2/spaces/s1/members",
    { email: "di@example.com", role: "COHOST" },
    'Make "di@example.com" CO-HOST of the meeting "abc-mnop-xyz": they join without knocking, may record, mute and remove people, turn host controls off and end the call, and may get its recordings, transcripts and notes. As account "work"'
  ),
  asking(
    updateMember,
    describeUpdateMember,
    { ...meeting, ...cy, role: "ROLE_UNSPECIFIED" },
    "PATCH /v2/spaces/s1/members/m2",
    { role: "ROLE_UNSPECIFIED" },
    'In the meeting "abc-mnop-xyz": take co-host from "cy@example.com". Whoever loses it may still get the files of a call going on now. As account "work"'
  ),
  asking(
    batchUpdateMembers,
    describeBatchUpdateMembers,
    {
      ...meeting,
      members: [
        { ...bo, role: "COHOST" },
        { ...cy, role: "ROLE_UNSPECIFIED" },
      ],
    },
    "POST /v2/spaces/s1/members:batchUpdate",
    {
      requests: [
        { member: { name: "spaces/s1/members/m1", role: "COHOST" } },
        { member: { name: "spaces/s1/members/m2", role: "ROLE_UNSPECIFIED" } },
      ],
      updateMask: "role",
    },
    'Meeting "abc-mnop-xyz": make "bo@example.com" CO-HOST, take co-host from "cy@example.com". Google names no role for some now. A co-host may record/mute/remove/end the call/turn controls off/get its files. Former ones may still get files. As account "work"'
  ),
  asking(
    deleteMember,
    describeDeleteMember,
    { ...meeting, ...cy },
    "DELETE /v2/spaces/s1/members/m2",
    undefined,
    'Take "cy@example.com", CO-HOST, off the meeting "abc-mnop-xyz": they have to knock from then on, unless its settings let them in. They may still get the files of a call going on now. As account "work"'
  ),
];

for (const one of cases) {
  test(`${one.id} sends nothing the person said no to`, async () => {
    const { failure, sent } = await one.denied();
    assert.ok(failure instanceof NeedsPersonApproval, JSON.stringify(failure));
    assert.deepEqual(sent, []);
  });

  test(`${one.id} changes nothing in another meeting, and says no code or address`, async () => {
    const { changes, failure } = await one.elsewhere();
    assert.ok(failure instanceof NotWhatWasApproved, JSON.stringify(failure));
    assert.equal(failure.reason, "other_meeting");
    assert.deepEqual(changes, []);
    assert.doesNotMatch(
      `${failure.message} ${JSON.stringify(failure)}`,
      /example|abc|xyz/u
    );
  });

  test(`${one.id} sends its one change once approved, and says what it does`, async () => {
    const { changes, result } = await one.approved();
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.deepEqual(
      changes.map(({ body, method, path }) => [`${method} ${path}`, body]),
      [[one.change, one.body]]
    );
    assert.equal(await one.read(), one.line);
  });
}

test("a meeting that records itself is made only once the person approved it", async () => {
  for (const setting of [
    "auto_recording",
    "auto_smart_notes",
    "auto_transcription",
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one setting after the other.
    const { changes, failure } = await runs(
      createSpace,
      { config: { access_type: "OPEN", [setting]: "ON" } },
      there()
    );
    assert.ok(failure instanceof AsksFirst, setting);
    assert.equal(failure.function_id, createAnySpace.id);
    assert.deepEqual(changes, []);
  }
  const input = {
    config: { access_type: "OPEN", auto_recording: "ON" } as const,
  };
  const refused = await denied(createAnySpace, input, there());
  assert.deepEqual(refused.sent, []);
  const made = await allowed(createAnySpace, input, there());
  assert.deepEqual(
    made.sent.map(({ method, path }) => `${method} ${path}`),
    ["POST /v2/spaces"]
  );
  assert.equal(
    await lineOf(describeCreateAnySpace, input),
    "Make a Google Meet meeting: ANYONE with link or phone number joins without knocking, RECORDED by itself, no Gemini notes by itself, not transcribed by itself. Whoever joins is recorded, and invited people may get the files by themselves. As default account"
  );
});

test("a meeting nobody has the link of is made without asking, open or not", async () => {
  for (const input of [
    {},
    { config: { access_type: "OPEN", auto_recording: "OFF" } as const },
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one meeting after the other.
    const { changes } = await runs(createSpace, input, there());
    assert.equal(changes.length, 1);
  }
});

const OFF = {
  recordingConfig: { autoRecordingGeneration: "OFF" },
  smartNotesConfig: { autoSmartNotesGeneration: "OFF" },
  transcriptionConfig: { autoTranscriptionGeneration: "OFF" },
};

test("a meeting is made with recording, transcribing and notes off unless the call gives them", async () => {
  const [made, open, asked] = await Promise.all([
    runs(createSpace, {}, there()),
    runs(createSpace, { config: { access_type: "OPEN" } }, there()),
    allowed(createAnySpace, { config: { auto_transcription: "ON" } }, there()),
  ]);
  assert.deepEqual(
    [made, open, asked].map(({ changes }) => changes.map(({ body }) => body)),
    [
      [{ config: { artifactConfig: OFF } }],
      [{ config: { accessType: "OPEN", artifactConfig: OFF } }],
      [
        {
          config: {
            artifactConfig: {
              ...OFF,
              transcriptionConfig: { autoTranscriptionGeneration: "ON" },
            },
          },
        },
      ],
    ]
  );
});

test("a meeting that records by the account's default all the same is a failure with its id", async () => {
  const records = there({
    space: () => ({
      ...SPACE,
      config: {
        artifactConfig: {
          recordingConfig: { autoRecordingGeneration: "ON" },
          smartNotesConfig: { autoSmartNotesGeneration: "ON" },
        },
      },
    }),
  });
  const { failure } = await runs(createSpace, {}, records);
  assert.ok(failure instanceof RecordsByItself, JSON.stringify(failure));
  assert.equal(failure.space_id, "s1");
  assert.deepEqual(failure.settings, ["auto_recording", "auto_smart_notes"]);
  // What the person approved is no failure; what they did not read still is.
  const asked = await allowed(
    createAnySpace,
    { config: { auto_recording: "ON" } },
    records
  );
  assert.ok(asked.failure instanceof RecordsByItself);
  assert.deepEqual(asked.failure.settings, ["auto_smart_notes"]);
});

/** Why an approved call was held back, after nothing was changed. */
const held = async (ran: ReturnType<typeof allowed>) => {
  const { changes, failure } = await ran;
  assert.deepEqual(changes, []);
  assert.ok(failure instanceof NotWhatWasApproved, JSON.stringify(failure));
  return failure.reason;
};

const opens = {
  ...meeting,
  config: { access_type: "OPEN" },
  config_now: { access_type: "RESTRICTED" },
} as const;
const ends = {
  ...meeting,
  conference_id: "c1",
  started_now: "2026-12-07T10:00:00Z",
};

const listed: Route = ({ path }) =>
  path.endsWith("/members") ? { members: [BO] } : BO;

const CODE = "abc-mnop-xyz";
/** The same code as somebody may write it, which the contract cannot tell from an id. */
const BARE = "abcmnopxyz";

test("a meeting's code is not taken for its id, and is never logged", async () => {
  const change = {
    ...meeting,
    config: opens.config,
    config_now: opens.config_now,
  };
  const refused = [
    async () => await runs(updateSpace, { ...change, space_id: CODE }, there()),
    async () => await runs(endConference, { ...ends, space_id: CODE }, there()),
    async () =>
      await runs(
        createMember,
        { ...meeting, email: "di@example.com", space_id: CODE },
        there()
      ),
    async () =>
      await runs(
        updateMember,
        { ...meeting, ...bo, role: "COHOST", space_id: CODE },
        there()
      ),
    async () =>
      await runs(deleteMember, { ...meeting, ...bo, space_id: CODE }, there()),
    async () => await runs(listMembers, { space_id: CODE }, there()),
    async () =>
      await runs(getMember, { member_id: "m1", space_id: CODE }, there()),
  ];
  for (const run of refused) {
    // oxlint-disable-next-line no-await-in-loop -- events of calls made at once would mix.
    const { failure, sent } = await run();
    assert.ok(failure !== undefined && "code" in failure);
    assert.equal(failure.code, "invalid_input");
    assert.deepEqual(sent, []);
  }

  const logs = [
    async () => await runs(getSpace, { space_id: CODE }, there()),
    async () =>
      await runs(listMembers, { space_id: BARE }, there({ member: listed })),
    async () =>
      await runs(getMember, { member_id: "m1", space_id: BARE }, there()),
    async () =>
      await allowed(updateSpace, { ...change, space_id: BARE }, there()),
    async () =>
      await allowed(
        deleteMember,
        { ...meeting, ...bo, space_id: BARE },
        there()
      ),
  ];
  const reasons: unknown[] = [];
  for (const run of logs) {
    // oxlint-disable-next-line no-await-in-loop -- as above.
    const { changes, events, failure } = await run();
    assert.deepEqual(changes, []);
    reasons.push(
      failure instanceof NotWhatWasApproved ? failure.reason : failure
    );
    // oxlint-disable-next-line no-await-in-loop -- as above.
    await Effect.runPromise(
      waitFor("the call's wide event", () =>
        events.some(({ action }) => String(action).startsWith("google-meet::"))
      )
    );
    const text = eventText(events);
    assert.ok(text.includes('"space":"s1"'), text);
    assert.equal(text.includes(CODE), false, text);
    assert.equal(text.includes(BARE), false, text);
  }
  assert.deepEqual(reasons, [
    undefined,
    undefined,
    undefined,
    "not_its_id",
    "not_its_id",
  ]);
});

test("a setting, a call or a member that is not as the person read it changes nothing", async () => {
  const { activeConference: _call, ...quiet } = SPACE;
  const settings = there({
    space: () => ({ ...SPACE, config: { accessType: "TRUSTED" } }),
  });
  assert.equal(
    await held(allowed(updateSpace, opens, settings)),
    "other_settings"
  );
  assert.equal(
    await held(allowed(endConference, ends, there({ space: () => quiet }))),
    "no_call"
  );
  assert.equal(
    await held(
      allowed(endConference, { ...ends, conference_id: "c0" }, there())
    ),
    "other_call"
  );
  assert.equal(
    await held(
      allowed(
        endConference,
        { ...ends, started_now: "2026-12-07T09:00:00Z" },
        there()
      )
    ),
    "other_call"
  );
  // The second member too, not only the first.
  const members = [
    { ...bo, role: "COHOST" as const },
    { ...cy, email_now: "di@example.com", role: "ROLE_UNSPECIFIED" as const },
  ];
  assert.equal(
    await held(allowed(batchUpdateMembers, { ...meeting, members }, there())),
    "other_member"
  );
  assert.equal(
    await held(
      allowed(deleteMember, { ...meeting, ...cy, role_now: null }, there())
    ),
    "other_role"
  );
});

test("a setting, a call or an address Google leaves out is refused, never read as off or none", async () => {
  const { email: _email, ...unnamed } = BO;
  const { meetingCode: _code, ...codeless } = SPACE;
  const change = { ...meeting, ...bo, role: "COHOST" as const };
  assert.deepEqual(
    await Promise.all([
      held(
        allowed(
          updateSpace,
          opens,
          there({ space: () => ({ ...SPACE, config: {} }) })
        )
      ),
      held(allowed(updateSpace, opens, there({ space: () => codeless }))),
      // A call goes on, and Google does not say which.
      held(
        allowed(
          endConference,
          ends,
          there({ space: () => ({ ...SPACE, activeConference: {} }) })
        )
      ),
      held(allowed(updateMember, change, there({ member: () => unnamed }))),
    ]),
    ["not_told", "not_told", "not_told", "not_told"]
  );
});

test("a member Google names no role for can be made co-host and removed, until it names one", async () => {
  const { role: _role, ...roleless } = BO;
  const change = { ...meeting, ...bo, role: "COHOST" as const };
  const gone = { ...meeting, ...bo };
  // Left out, or said as the default: the same to the person.
  for (const member of [roleless, BO]) {
    const world = there({ member: () => member });
    // oxlint-disable-next-line no-await-in-loop -- one approval at a time.
    const changed = await allowed(updateMember, change, world);
    // oxlint-disable-next-line no-await-in-loop -- as above.
    const removed = await allowed(deleteMember, gone, world);
    // oxlint-disable-next-line no-await-in-loop -- as above.
    const read = await runs(
      getMember,
      { member_id: "m1", space_id: "s1" },
      world
    );
    assert.deepEqual(
      [...changed.changes, ...removed.changes].map(({ method }) => method),
      ["PATCH", "DELETE"]
    );
    assert.ok(read.result._tag === "Success");
    assert.equal(read.result.success.role, null);
  }
  // A role named since the person read it, and one this worker does not know.
  for (const role of ["COHOST", "SOMETHING_NEW"]) {
    const world = there({ member: () => ({ ...BO, role }) });
    // oxlint-disable-next-line no-await-in-loop -- as above.
    const changed = await held(allowed(updateMember, change, world));
    // oxlint-disable-next-line no-await-in-loop -- as above.
    const removed = await held(allowed(deleteMember, gone, world));
    assert.deepEqual([changed, removed], ["other_role", "other_role"]);
  }
  assert.equal(
    await lineOf(describeUpdateMember, change),
    'In the meeting "abc-mnop-xyz": make "bo@example.com" CO-HOST. Google names no role for them now. A co-host may record, mute and remove people, turn host controls off and end the call, and may get its recordings, transcripts and notes. As account "work"'
  );
  assert.equal(
    await lineOf(describeDeleteMember, gone),
    'Take "bo@example.com" off the meeting "abc-mnop-xyz": they have to knock from then on, unless its settings let them in. Google names no role for them now. As account "work"'
  );
  const same = await runs(
    updateMember,
    { ...change, role: "ROLE_UNSPECIFIED" },
    there()
  );
  assert.ok(same.failure !== undefined && "code" in same.failure);
  assert.equal(same.failure.code, "invalid_input");
});

test("turning host controls off says and checks the limits that resets", async () => {
  const input = {
    ...meeting,
    config: { moderation: "OFF" },
    config_now: {
      chat_restriction: "HOSTS_ONLY",
      default_join_as_viewer: "OFF",
      moderation: "ON",
      present_restriction: "HOSTS_ONLY",
      reaction_restriction: "NO_RESTRICTION",
    },
  } as const;
  assert.equal(
    await lineOf(describeUpdateSpace, input),
    'Change Meet "abc-mnop-xyz": host controls OFF (organisation may record/mute/remove). That resets only hosts chat/present, all react, join as contributors. As account "work"'
  );
  const { changes } = await allowed(updateSpace, input, there());
  assert.equal(changes.length, 1);
  assert.equal(
    await held(
      allowed(
        updateSpace,
        {
          ...input,
          config_now: {
            ...input.config_now,
            chat_restriction: "NO_RESTRICTION",
          },
        },
        there()
      )
    ),
    "other_settings"
  );
});

test("a new meeting's line says who joins and which limits hold, also where the call does not", async () => {
  const lines = await Promise.all(
    [
      { auto_transcription: "ON" } as const,
      { chat_restriction: "HOSTS_ONLY" } as const,
      { chat_restriction: "HOSTS_ONLY", moderation: "ON" } as const,
    ].map(async (config) => await lineOf(describeCreateAnySpace, { config }))
  );
  const [transcribed = "", limited = "", moderated = ""] = lines;
  assert.match(transcribed, /meeting: who joins: as the account has it, /u);
  assert.match(limited, /limits hold only while host controls are on/u);
  assert.match(moderated, /other limits as the account has them/u);
  assert.doesNotMatch(moderated, /hold only while/u);
});

/** The meeting with host controls off, and the limits Google says beside that. */
const off = (
  moderationRestrictions: Partial<typeof SPACE.config.moderationRestrictions>
) =>
  there({
    space: () => ({
      ...SPACE,
      config: { moderation: "OFF", moderationRestrictions },
    }),
  });

test("turning host controls on names the limits that then hold, those Google does not say too", async () => {
  const google = off({
    chatRestriction: "HOSTS_ONLY",
    defaultJoinAsViewerType: "OFF",
  });
  const input = {
    ...meeting,
    config: { moderation: "ON", present_restriction: "HOSTS_ONLY" },
    config_now: {
      chat_restriction: "HOSTS_ONLY",
      default_join_as_viewer: "OFF",
      moderation: "OFF",
      present_restriction: "NO_RESTRICTION",
    },
  } as const;
  assert.equal(
    await lineOf(describeUpdateSpace, input),
    'Change the meeting "abc-mnop-xyz" for everyone who has its link: host controls on, only hosts show their screen. Then also: only hosts chat, people join as contributors, limits on reactions Google does not say. As account "work"'
  );
  const said = off({
    chatRestriction: "HOSTS_ONLY",
    defaultJoinAsViewerType: "OFF",
    presentRestriction: "NO_RESTRICTION",
  });
  const { changes } = await allowed(updateSpace, input, said);
  assert.equal(changes.length, 1);
  // The limit the call sets is not said by Google here, so what it replaces cannot be held.
  assert.equal(await held(allowed(updateSpace, input, google)), "not_told");
  // Google says the limit on reactions after all: the person has not read it.
  assert.equal(
    await held(
      allowed(
        updateSpace,
        input,
        off({
          chatRestriction: "HOSTS_ONLY",
          defaultJoinAsViewerType: "OFF",
          presentRestriction: "NO_RESTRICTION",
          reactionRestriction: "HOSTS_ONLY",
        })
      )
    ),
    "other_settings"
  );
});

test("a setting in a word this worker does not know sends the person to Google Meet", async () => {
  const turnOn = {
    ...meeting,
    config: { moderation: "ON" },
    config_now: { moderation: "OFF" },
  } as const;
  const strange = there({
    space: () => ({
      ...SPACE,
      config: {
        accessType: "SOMETHING_NEW",
        moderation: "OFF",
        moderationRestrictions: { chatRestriction: "SOMETHING_NEW" },
      },
    }),
  });
  assert.equal(await held(allowed(updateSpace, turnOn, strange)), "not_told");
  assert.equal(await held(allowed(updateSpace, opens, strange)), "not_told");
});

test("only a refusal that reading again could settle asks to read again", () => {
  assert.equal(
    new NotWhatWasApproved({ reason: "not_told" }).message,
    "Nothing was changed: Google does not say what this call holds it to: the person does it in Google Meet."
  );
  assert.match(
    new NotWhatWasApproved({ reason: "other_role" }).message,
    /\. Read it again and ask with what it says now\.$/u
  );
});

test("the ordinary calls with many settings fit, with ordinary and long account names", async () => {
  const limits = {
    chat_restriction: "HOSTS_ONLY",
    default_join_as_viewer: "OFF",
    present_restriction: "HOSTS_ONLY",
    reaction_restriction: "NO_RESTRICTION",
  } as const;
  const update = {
    ...meeting,
    config: { access_type: "TRUSTED", auto_recording: "ON", moderation: "ON" },
    config_now: {
      ...limits,
      access_type: "RESTRICTED",
      auto_recording: "OFF",
      moderation: "OFF",
    },
  } as const;
  assert.equal(
    await lineOf(describeUpdateSpace, {
      ...update,
      account: "ada-example-com",
    }),
    'Change Meet "abc-mnop-xyz": organisation/invited/phones join (now only invited), RECORDED, host controls on. Then: only hosts chat/present, all react, join as contributors. Records ALL; guests may get files. As account "ada-example-com"'
  );
  const account = "a".repeat(32);
  const made = await Promise.all(
    [
      {
        auto_transcription: "ON",
        default_join_as_viewer: "OFF",
        moderation: "ON",
      } as const,
      {
        ...limits,
        access_type: "TRUSTED",
        auto_recording: "ON",
        moderation: "ON",
      } as const,
    ].map(
      async (config) =>
        await lineOf(describeCreateAnySpace, { account, config })
    )
  );
  const changed = await lineOf(describeUpdateSpace, { ...update, account });
  for (const line of [...made, changed]) {
    assert.ok(line.endsWith(`. As account "${account}"`), line);
  }
});

test("a limit set while host controls are left as they are says that it needs them", async () => {
  assert.match(
    await lineOf(describeUpdateSpace, {
      ...meeting,
      config: { chat_restriction: "HOSTS_ONLY" },
      config_now: { chat_restriction: "NO_RESTRICTION" },
    }),
    /only hosts chat\. Such limits hold only while host controls are on/u
  );
});

test("a change that leaves out what is now, changes nothing or resets what it sets is refused", async () => {
  const wrong = [
    { ...opens, config_now: {} },
    { ...opens, config_now: { access_type: "OPEN" } },
    { ...opens, config: {}, config_now: {} },
    {
      ...opens,
      config: { moderation: "OFF" },
      config_now: { moderation: "ON" },
    },
    {
      ...opens,
      config_now: { access_type: "RESTRICTED", moderation: "ON" },
    },
  ] as const;
  for (const input of wrong) {
    // oxlint-disable-next-line no-await-in-loop -- one change after the other.
    const { failure, sent } = await runs(updateSpace, input, there());
    assert.ok(failure !== undefined && "code" in failure);
    assert.equal(failure.code, "invalid_input");
    assert.deepEqual(sent, []);
  }
});

test("a field a write does not take is refused by its name, inside its settings too", async () => {
  const made = await runs(
    untyped(createSpace),
    { config: { access_type: "OPEN", recording: "ON" } },
    there()
  );
  const added = await allowed(
    untyped(createMember),
    { ...meeting, email: "di@example.com", notify: true },
    there()
  );
  for (const [{ changes, failure }, field] of [
    [made, "config.recording"],
    [added, "notify"],
  ] as const) {
    // As it comes back over the wire: the caller reads which field it was.
    assert.ok(failure instanceof CallFailed);
    assert.equal(failure.code, "invalid_input");
    assert.ok(failure.message.endsWith(`it takes no field ${field}`));
    assert.deepEqual(changes, []);
  }
});

test("more members than a line can name are refused, and the line says so", async () => {
  const members = Array.from({ length: 12 }, (_, at) => ({
    email_now: `firstname.lastname${at}@example.com`,
    member_id: `m${at}`,
    role: "COHOST" as const,
    role_now: null,
  }));
  assert.match(
    await lineOf(describeBatchUpdateMembers, { ...meeting, members }),
    /^This will be refused: /u
  );
  const { failure, sent } = await runs(
    batchUpdateMembers,
    { ...meeting, members },
    there()
  );
  assert.ok(failure !== undefined && "code" in failure);
  assert.equal(failure.code, "invalid_input");
  assert.deepEqual(sent, []);
});

test("what happens inside a call is refused and nothing is sent, leaving it too", async () => {
  const written = await runs(
    sendChat,
    { conference_id: "c1", text: "Hello" },
    there()
  );
  const left = await runs(leaveConference, { conference_id: "c1" }, there());
  for (const { failure, sent } of [written, left]) {
    assert.ok(failure instanceof NotOffered, JSON.stringify(failure));
    assert.deepEqual(sent, []);
  }
});
