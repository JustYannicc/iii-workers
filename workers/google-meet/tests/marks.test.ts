// What runs, what asks and what is refused: nothing is sent without the person's approval of
// exactly that call, nothing is changed when the meeting, a setting or a member is not what they
// read, and what Google leaves out is never read as off.
import assert from "node:assert/strict";

import type { Sent } from "connect/testing";
import { Effect } from "effect";
import { eventText, waitFor } from "iii-effect";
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
  FieldNotTaken,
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
    'Change the meeting abc-mnop-xyz for all: ANYONE joins (now only invited join), RECORDED. Records ALL who join; invited may get the files. As account "work"'
  ),
  asking(
    endConference,
    describeEndConference,
    { ...meeting, conference_id: "c1", started_now: "2026-12-07T10:00:00Z" },
    "POST /v2/spaces/s1:endActiveConference",
    {},
    'END the call in the meeting abc-mnop-xyz, going on since 2026-12-07T10:00:00Z, for everyone in it. As account "work"'
  ),
  asking(
    createMember,
    describeCreateMember,
    { ...meeting, email: "di@example.com", role: "COHOST" },
    "POST /v2/spaces/s1/members",
    { email: "di@example.com", role: "COHOST" },
    'Make "di@example.com" CO-HOST of the meeting abc-mnop-xyz: they join without knocking, may mute and remove people and end the call, and may get its recordings. As account "work"'
  ),
  asking(
    updateMember,
    describeUpdateMember,
    { ...meeting, ...cy, role: "ROLE_UNSPECIFIED" },
    "PATCH /v2/spaces/s1/members/m2",
    { role: "ROLE_UNSPECIFIED" },
    'In the meeting abc-mnop-xyz: take co-host from "cy@example.com". As account "work"'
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
    'In the meeting abc-mnop-xyz: make "bo@example.com" CO-HOST, take co-host from "cy@example.com". Google names no role now for whom this makes co-host. A co-host may mute and remove people and end the call, and may get its recordings. As account "work"'
  ),
  asking(
    deleteMember,
    describeDeleteMember,
    { ...meeting, ...cy },
    "DELETE /v2/spaces/s1/members/m2",
    undefined,
    'Take "cy@example.com", CO-HOST, off the meeting abc-mnop-xyz: they have to knock from then on, unless its settings let them in. As account "work"'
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
    "Make a Google Meet meeting: ANYONE with the link joins without knocking, RECORDED by itself, no notes by Gemini by itself, not transcribed by itself. Everyone who joins is recorded, and invited people may get the files by themselves. As default account"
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
    'In the meeting abc-mnop-xyz: make "bo@example.com" CO-HOST. Google names no role for them now. A co-host may mute and remove people and end the call, and may get its recordings. As account "work"'
  );
  assert.equal(
    await lineOf(describeDeleteMember, gone),
    'Take "bo@example.com" off the meeting abc-mnop-xyz: they have to knock from then on, unless its settings let them in. Google names no role for them now. As account "work"'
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
    'Change the meeting abc-mnop-xyz for everyone who has its link: host controls OFF. That resets only hosts chat, people join as contributors, only hosts show their screen, everyone may react. As account "work"'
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
    [made, "recording"],
    [added, "notify"],
  ] as const) {
    assert.ok(failure instanceof FieldNotTaken, JSON.stringify(failure));
    assert.deepEqual(failure.fields, [field]);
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
    /and \d+ MORE who do not fit: this will be REFUSED/u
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

test("what happens inside a call refuses before anybody is asked, leaving it too", async () => {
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
