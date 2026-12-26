// The lines against Google's own pages: what a change in a meeting really gives, takes away or
// shows, where the plain name of it would tell the person less. The pages are beside the lines.
import assert from "node:assert/strict";

import { test } from "vitest";

import {
  describeBatchUpdateMembers,
  describeCreateAnySpace,
  describeCreateMember,
  describeCreatePoll,
  describeDeleteMember,
  describeRemoveParticipant,
  describeSendChat,
  describeSetBreakoutRooms,
  describeStartLiveStream,
  describeStopRecording,
  describeUpdateSpace,
} from "../src/contracts.ts";
import { lineOf, linesOf } from "./approvals.ts";

const meeting = {
  account: "work",
  meeting_code_now: "abc-mnop-xyz",
  space_id: "s1",
};
const call = { account: "work", conference_id: "c1" };
const ada = {
  email_now: "ada@example.com",
  member_id: "m1",
  role: "ROLE_UNSPECIFIED",
  role_now: "COHOST",
} as const;
const bo = {
  email_now: "bo@example.com",
  member_id: "m2",
  role: "COHOST",
  role_now: null,
} as const;

test("without host controls anyone in the organisation may record, mute and remove people", async () => {
  const [made, changed] = [
    await lineOf(describeCreateAnySpace, {
      account: "work",
      config: { moderation: "OFF" },
    }),
    await lineOf(describeUpdateSpace, {
      ...meeting,
      config: { moderation: "OFF" },
      config_now: {
        chat_restriction: "HOSTS_ONLY",
        default_join_as_viewer: "ON",
        moderation: "ON",
        present_restriction: "HOSTS_ONLY",
        reaction_restriction: "HOSTS_ONLY",
      },
    }),
  ];
  assert.match(made, /OFF \(.*organisation may record.*mute.*remove.*\)/u);
  assert.match(changed, /OFF \(organisation may record\/mute\/remove\)/u);
});

test("an open meeting is joined by its phone number too", async () => {
  assert.match(
    await lineOf(describeCreateAnySpace, {
      account: "work",
      config: { access_type: "OPEN" },
    }),
    /ANYONE with link or phone number joins without knocking/u
  );
});

test("a co-host may record and turn host controls off, in the short wording too", async () => {
  const [full = "", short = ""] = await linesOf(
    describeCreateMember,
    ["di@example.com", `${"d".repeat(48)}@example.com`].map((email) => ({
      ...meeting,
      email,
      role: "COHOST" as const,
    }))
  );
  assert.match(full, /may record, mute and remove people, turn host controls/u);
  assert.match(
    short,
    /may record\/mute\/remove\/end the call\/turn controls off\/get its files\./u
  );
});

test("who stops being co-host may still get the files of the call, and only then the line says it", async () => {
  const stillGets = /may still get (?:the )?files/u;
  const { role: _role, ...removed } = ada;
  assert.match(
    await lineOf(describeDeleteMember, { ...meeting, ...removed }),
    stillGets
  );
  const [taken = "", swapped = "", given = ""] = await linesOf(
    describeBatchUpdateMembers,
    [[ada], [ada, bo], [bo]].map((members) => ({ ...meeting, members }))
  );
  assert.match(taken, stillGets);
  assert.match(swapped, stillGets);
  assert.doesNotMatch(given, stillGets);
});

test("making two people co-host, or one instead of another, still fits one line", async () => {
  const cy = { ...bo, email_now: "cy@example.com", member_id: "m3" };
  const lines = await linesOf(
    describeBatchUpdateMembers,
    [
      [bo, cy],
      [bo, ada],
    ].map((members) => ({ ...meeting, members }))
  );
  for (const line of lines) {
    assert.ok(line.endsWith('. As account "work"'), line);
    assert.doesNotMatch(line, /REFUSED/u);
  }
});

test("what acts inside a call says whom it reaches and what they may still do", async () => {
  assert.equal(
    await lineOf(describeRemoveParticipant, { ...call, participant_id: "p1" }),
    'Throw the participant "p1" out of the call "c1": not blocked, so they may come back. As account "work"'
  );
  assert.equal(
    await lineOf(describeSendChat, { ...call, text: "Hello" }),
    'Write "Hello" to everyone in the call "c1", and maybe to invited people of the organisation who are not in it. As account "work"'
  );
  assert.equal(
    await lineOf(describeCreatePoll, {
      ...call,
      options: ["Mon", "Tue"],
      question: "Which day?",
    }),
    'Ask everyone in the call "c1" "Which day?", to choose from "Mon", "Tue"; live stream viewers too. The host gets names with answers. As account "work"'
  );
  assert.equal(
    await lineOf(describeSetBreakoutRooms, {
      ...call,
      minutes: 10,
      rooms: [{ name: "A", participant_ids: ["p1"] }],
    }),
    'Ask the people in the call "c1" to move to breakout rooms for 10 min: "A" with "p1". As account "work"'
  );
  assert.equal(
    await lineOf(describeStartLiveStream, call),
    'Stream the call "c1" LIVE to everyone the organisation lets watch; they may read its chat and write in it. As account "work"'
  );
});

const CAPTURES = [
  "auto_recording",
  "auto_smart_notes",
  "auto_transcription",
] as const;
const SWITCH = [undefined, "OFF", "ON"] as const;
/** The three settings in every combination, each on, off or not given; not one with none given. */
const captures = SWITCH.flatMap((recording) =>
  SWITCH.flatMap((notes) =>
    SWITCH.map((transcript) => {
      const given = [recording, notes, transcript];
      return Object.fromEntries(
        CAPTURES.flatMap((field, at) => {
          const set = given[at];
          return set === undefined ? [] : [[field, set] as const];
        })
      );
    })
  )
).filter((config) => Object.keys(config).length > 0);

test("only a recording is called one, whatever else the meeting keeps, in the short wording too", async () => {
  const other = { OFF: "ON", ON: "OFF" } as const;
  const made = await linesOf(
    describeCreateAnySpace,
    captures.map((config) => ({ account: "work", config }))
  );
  const changes = captures.map((config) => ({
    ...meeting,
    config,
    config_now: Object.fromEntries(
      Object.entries(config).map(([field, set]) => [field, other[set]])
    ),
  }));
  const full = await linesOf(describeUpdateSpace, changes);
  // With this much beside it there is room for the short wording alone.
  const short = await linesOf(
    describeUpdateSpace,
    changes.map(({ config, config_now, ...change }) => ({
      ...change,
      config: {
        ...config,
        access_type: "TRUSTED" as const,
        attendance_report: "GENERATE_REPORT" as const,
        entry_point_access: "CREATOR_APP_ONLY" as const,
      },
      config_now: {
        ...config_now,
        access_type: "OPEN" as const,
        attendance_report: "DO_NOT_GENERATE" as const,
        entry_point_access: "ALL" as const,
      },
    }))
  );
  assert.ok(short.some((line) => line.startsWith("Change Meet ")));
  for (const [at, config] of captures.entries()) {
    const isOn = (field: (typeof CAPTURES)[number]) => config[field] === "ON";
    const isAnyOn = CAPTURES.some(isOn);
    for (const line of [made[at] ?? "", full[at] ?? "", short[at] ?? ""]) {
      const said = `${JSON.stringify(config)}: ${line}`;
      assert.equal(
        /Whoever joins is recorded|Records ALL/u.test(line),
        isOn("auto_recording"),
        said
      );
      assert.equal(
        /written down|Notes are taken|Captures ALL/u.test(line),
        isAnyOn && !isOn("auto_recording"),
        said
      );
      assert.equal(/may get (?:the )?files/u.test(line), isAnyOn, said);
      // Off is off by itself: somebody may still start it in the call.
      assert.doesNotMatch(line, /not RECORDED|not TRANSCRIBED/u);
    }
    assert.match(short[at] ?? "", /^Change Meet /u);
  }
});

test("stopping one capture never says that nothing is kept from then on", async () => {
  const lines = await linesOf(
    describeStopRecording,
    (["recording", "smart_notes", "transcript"] as const).map((what) => ({
      ...call,
      what,
    }))
  );
  assert.equal(
    lines[1],
    'Stop Gemini\'s notes of the call "c1" for everyone. Only this stops: another recording, transcript or notes going on still keep what is said. As account "work"'
  );
  for (const line of lines) {
    assert.match(line, /Only this stops/u);
    assert.doesNotMatch(line, /not kept/u);
  }
});
