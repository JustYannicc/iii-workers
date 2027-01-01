// Somebody in a project: what a group gives them besides, and what adding, changing and removing them
// does and says, on the project of members-world.ts.
import assert from "node:assert/strict";

import { wentTo } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Predicate } from "effect";
import { call } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { test } from "vitest";

import {
  addMember,
  changeMember,
  describeAddMember,
  describeChangeMember,
  describeRemoveMember,
  listMembers,
  NotWhatWasApproved,
  removeMember,
  viewMember,
} from "../src/contracts.ts";
import { lineOf } from "./change.ts";
import { fromSession, gate, gitlab, ok, SESSION } from "./fixtures.ts";
import {
  grace,
  GRACE,
  listed,
  members,
  P,
  SELF,
  TEAM,
} from "./members-world.ts";
import type { World } from "./members-world.ts";

const at = {
  name_now: "Grace Hopper",
  project: "team/engine",
  user_id: GRACE,
  username: "grace.hopper",
};
const ADD = { ...at, expires_at: null, role: "developer" } as const;
const CHANGE = {
  ...at,
  expires_at: null,
  expires_at_now: null,
  role: "maintainer",
  role_now: "developer",
} as const;
const REMOVE = {
  ...at,
  role_now: "developer",
  through_groups: "none",
  visibility: "private",
} as const;

const writes = (sent: readonly Sent[]) =>
  sent.filter(({ method }) => method !== "GET");

/** A call the person approved, on that project. */
const approved = async <I, O, E>(
  contract: FunctionSpec<I, O, E>,
  input: I,
  world: World = {}
) => {
  gate.clear();
  gate.allow(contract, input, SESSION);
  const { run, sent } = gitlab(members(world));
  const result = await run(call(contract, input, fromSession));
  return { result, sent };
};
/** What it answers. */
const done = async <I, O, E>(
  contract: FunctionSpec<I, O, E>,
  input: I,
  world: World = {}
) => {
  const { result, sent } = await approved(contract, input, world);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return { answer: result.success, sent };
};
/** Why it changed nothing: the failure's name, and its reason or capability. */
const refusedFor = async <I, O, E>(
  contract: FunctionSpec<I, O, E>,
  input: I,
  world: World
) => {
  const { result, sent } = await approved(contract, input, world);
  assert.ok(result._tag === "Failure", JSON.stringify(result));
  assert.deepEqual(writes(sent), []);
  const { failure } = result;
  if (failure instanceof NotWhatWasApproved) {
    return `${failure.what}: ${failure.reason}`;
  }
  assert.ok(Predicate.hasProperty(failure, "_tag"));
  return failure._tag;
};

const view = async (world: World = {}) => {
  const { run, sent } = gitlab(members(world));
  const result = await run(
    call(viewMember, { project: at.project, username: at.username })
  );
  return { result, sent };
};
const through = async (world: World) => {
  const { result } = await view(world);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return result.success.through_groups;
};

test("people are found by a part of their name, whatever lets them in", async () => {
  const ada = { ...listed(30), id: SELF, name: "Ada", username: "ada" };
  const { run, sent } = gitlab(
    ok([
      ada,
      listed(20, { expires_at: "2099-03-31", membership_state: "awaiting" }),
      { ...listed(5), id: 9, username: "min" },
    ])
  );
  const result = await run(
    call(listMembers, { project: at.project, search: "a" })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(
    result.success.members.map(({ awaiting, expires_at, role, username }) => [
      username,
      role,
      expires_at,
      awaiting,
    ]),
    [
      ["ada", "developer", null, undefined],
      ["grace.hopper", "reporter", "2099-03-31", true],
      // GitLab's "minimal access" is no role in a project.
      ["min", null, null, undefined],
    ]
  );
  assert.equal(result.success.next_page, null);
  assert.deepEqual(sent.map(wentTo), [
    `GET ${P}/members/all?per_page=20&query=a`,
  ]);
});

test("a member is their own role and end, and what groups give besides", async () => {
  const { result, sent } = await view({
    direct: listed(40, { expires_at: "2099-03-31" }),
    groups: { [TEAM]: listed(20) },
  });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    member: { ...grace, expires_at: "2099-03-31", role: "maintainer" },
    through_groups: "reporter",
    user: grace,
    visibility: "private",
  });
  assert.deepEqual(
    sent.map(wentTo).toSorted(),
    [
      `GET /api/v4/groups/${TEAM}/members/all/${SELF}`,
      `GET /api/v4/groups/${TEAM}/members/all/${GRACE}`,
      `GET ${P}`,
      `GET ${P}/groups?per_page=100&with_shared=true`,
      `GET ${P}/members/${GRACE}`,
      "GET /api/v4/user",
      "GET /api/v4/version",
      "GET /api/v4/users?username=grace.hopper",
    ].toSorted()
  );
});

test("somebody without a role of their own is there, and nobody by a name is not found", async () => {
  const { result } = await view({ direct: null });
  assert.ok(result._tag === "Success");
  assert.equal(result.success.member, null);
  const nobody = await view({ people: [] });
  assert.ok(nobody.result._tag === "Failure");
  assert.match(
    JSON.stringify(nobody.result.failure),
    /nobody by that username/u
  );
});

test("a role of this GitLab's own is named beside the one it is based on", async () => {
  const { result } = await view({
    direct: listed(20, { member_role: { name: "Reads secrets" } }),
  });
  assert.ok(result._tag === "Success");
  assert.equal(result.success.member?.custom_role, "Reads secrets");
});

const PERSONAL = { namespace: { id: 70, kind: "user" } };
const SHOWS: readonly (readonly [string, World, string])[] = [
  ["nobody but the project itself", {}, "none"],
  [
    "a project of a person's own, in no group",
    { project: PERSONAL, version: "16.0.0" },
    "none",
  ],
  ["its group", { groups: { [TEAM]: listed(30) } }, "developer"],
  ["an account that is not in its group", { outside: [TEAM] }, "unknown"],
  [
    "an account that is not in its group, though the group lists her",
    { groups: { [TEAM]: listed(30) }, outside: [TEAM] },
    "unknown",
  ],
  [
    "a group that does not show its members",
    { groups: { [TEAM]: "forbidden" } },
    "unknown",
  ],
  [
    "a group she waits to get into",
    { groups: { [TEAM]: listed(30, { membership_state: "awaiting" }) } },
    "unknown",
  ],
  [
    "a group where her role is one of its own",
    {
      groups: {
        [TEAM]: listed(20, { member_role: { name: "Reads secrets" } }),
      },
    },
    "unknown",
  ],
  ["an invited group she is not in", { invited: { 9: 30 } }, "none"],
  [
    "an invited group that does not list her, and the account is not in it",
    { invited: { 9: 30 }, outside: [9] },
    "unknown",
  ],
  [
    "a second invited group the account is not in",
    { invited: { 9: 30, 11: 30 }, outside: [11] },
    "unknown",
  ],
  [
    "an invited group the account is not in that gives no more than its own",
    {
      groups: { [TEAM]: listed(30) },
      invited: { 9: 30 },
      outside: [9],
    },
    "developer",
  ],
  [
    "an invited group she is in",
    { groups: { 9: listed(40) }, invited: { 9: 30 } },
    "unknown",
  ],
  [
    "an invited group the account cannot see",
    { invited: { 9: "hidden" } },
    "unknown",
  ],
  [
    "an invited group that does not show its members",
    { groups: { 9: "forbidden" }, invited: { 9: 30 } },
    "unknown",
  ],
  [
    "an invited group that gives no more than its own",
    { groups: { 9: listed(40), [TEAM]: listed(30) }, invited: { 9: 30 } },
    "developer",
  ],
  [
    "an invited group that may give more than its own",
    { groups: { 9: listed(40), [TEAM]: listed(20) }, invited: { 9: 30 } },
    "unknown",
  ],
  [
    "a project of a person's own and an invited group, on an old GitLab",
    { invited: { 9: 30 }, project: PERSONAL, version: "16.0.0" },
    "unknown",
  ],
  [
    "a project of a person's own and an invited group she is not in",
    { invited: { 9: 30 }, project: PERSONAL },
    "none",
  ],
  [
    "its group, on an old GitLab that may leave out one that gives more",
    { groups: { [TEAM]: listed(20) }, version: "17.3.9" },
    "unknown",
  ],
  ["a GitLab that may leave some groups out", { version: "17.3.9" }, "unknown"],
  ["the first GitLab that leaves none out", { version: "17.4.0-ee" }, "none"],
  ["a GitLab that does not say its version", { version: null }, "unknown"],
  [
    "more invited groups than are asked about",
    {
      invited: Object.fromEntries(
        Array.from({ length: 11 }, (_, index) => [index + 10, 30])
      ),
    },
    "unknown",
  ],
];
for (const [name, world, expected] of SHOWS) {
  test(`what groups give, with ${name}: ${expected}`, async () => {
    assert.equal(await through(world), expected);
  });
}

test("a project with more groups than one page says is unknown", async () => {
  const many = Array.from({ length: 100 }, (_, index) => ({
    full_path: "team",
    id: index,
  }));
  const { run } = gitlab((sent) =>
    sent.path === `${P}/groups` ? ok(many) : members()(sent)
  );
  const result = await run(
    call(viewMember, { project: at.project, username: at.username })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.through_groups, "unknown");
});

test("somebody is added by the id their name has, in the role and until the day given", async () => {
  const { answer, sent } = await done(
    addMember,
    { ...ADD, expires_at: "2099-03-31" },
    { answers: ok(listed(30, { expires_at: "2099-03-31" })) }
  );
  assert.deepEqual(answer, {
    added: true,
    member: { ...grace, expires_at: "2099-03-31", role: "developer" },
  });
  assert.deepEqual(
    writes(sent).map(({ body }) => body),
    [{ access_level: 30, expires_at: "2099-03-31", user_id: GRACE }]
  );
  const forever = await done(addMember, ADD, { answers: ok(listed(30)) });
  assert.deepEqual(writes(forever.sent)[0]?.body, {
    access_level: 30,
    user_id: GRACE,
  });
});

const QUEUED: Answer = {
  body: {
    message: { "grace.hopper": "Request queued for administrator approval." },
  },
  status: 202,
};
const HELD_BACK: readonly (readonly [string, Answer, RegExp])[] = [
  ["an administrator has to agree", QUEUED, /administrator/u],
  [
    "they wait for a seat",
    ok(listed(40, { membership_state: "awaiting" })),
    /waits/u,
  ],
  ["GitLab gave another role", ok(listed(20)), /another role or end date/u],
  [
    "GitLab gave another end date",
    ok(listed(40, { expires_at: "2099-01-01" })),
    /another role or end date/u,
  ],
];
for (const [name, answers, why] of HELD_BACK) {
  test(`it is not said to be done when ${name}`, async () => {
    const added = await done(
      addMember,
      { ...ADD, role: "maintainer" },
      { answers }
    );
    assert.equal(added.answer.added, false);
    assert.match(added.answer.why_not ?? "", why);
    const changed = await done(changeMember, CHANGE, { answers });
    assert.equal(changed.answer.changed, false);
    assert.match(changed.answer.why_not ?? "", why);
  });
}

test("a change sends the role and the end date, no end too, and hands back both as they were", async () => {
  const { answer, sent } = await done(
    changeMember,
    { ...CHANGE, expires_at_now: "2099-03-31" },
    {
      answers: ok(listed(40)),
      direct: listed(30, { expires_at: "2099-03-31" }),
    }
  );
  assert.deepEqual(writes(sent).map(wentTo), [`PUT ${P}/members/${GRACE}`]);
  assert.deepEqual(writes(sent)[0]?.body, {
    access_level: 40,
    expires_at: null,
  });
  assert.deepEqual(answer, {
    before: { ...grace, expires_at: "2099-03-31", role: "developer" },
    changed: true,
    member: { ...grace, expires_at: null, role: "maintainer" },
  });
});

test("a removal hands back what they had, and says whether GitLab still lists them", async () => {
  const gone = await done(removeMember, REMOVE);
  assert.deepEqual(gone.answer, {
    before: { ...grace, expires_at: null, role: "developer" },
    removed: true,
    still_in: false,
  });
  assert.deepEqual(gone.sent.slice(-2).map(wentTo), [
    `DELETE ${P}/members/${GRACE}`,
    `GET ${P}/members/all/${GRACE}`,
  ]);
  const stays = await done(
    removeMember,
    { ...REMOVE, through_groups: "reporter" },
    { after: ok(listed(20)), groups: { [TEAM]: listed(20) } }
  );
  assert.equal(stays.answer.still_in, true);
  const unread = await done(removeMember, REMOVE, {
    after: { body: {}, status: 500 },
  });
  assert.deepEqual(
    [unread.answer.removed, unread.answer.still_in],
    [true, undefined]
  );
});

test("whether somebody removed is still in is left out where a group may let them in", async () => {
  const unknown = { ...REMOVE, through_groups: "unknown" } as const;
  const world = { invited: { 9: 30 }, outside: [9] } as const;
  const open = await done(removeMember, unknown, world);
  assert.equal(open.answer.still_in, undefined);
  const stays = await done(removeMember, unknown, {
    ...world,
    after: ok(listed(20)),
  });
  assert.equal(stays.answer.still_in, true);
});

const itself = { ...grace, id: SELF };
const CUSTOM = listed(30, { member_role: { name: "Reads secrets" } });
/** What is otherwise than the person read, and what each change says of it. */
const OTHERWISE: readonly (readonly [string, World, string])[] = [
  ["the username is nobody's now", { people: [] }, "user: not_found"],
  [
    "the username is somebody else's now",
    { people: [{ ...grace, name: "Another" }] },
    "user: reads_otherwise",
  ],
  ["they are not in the project itself", { direct: null }, "member: not_found"],
  ["they have another role", { direct: listed(20) }, "member: reads_otherwise"],
  ["their role is one of this GitLab's own", { direct: CUSTOM }, "NotOffered"],
  [
    "the username and the name are somebody else's now",
    { people: [{ ...grace, id: 666 }] },
    "user: reads_otherwise",
  ],
];
for (const [name, world, expected] of OTHERWISE) {
  test(`nobody is changed or removed when ${name}`, async () => {
    assert.equal(await refusedFor(changeMember, CHANGE, world), expected);
    assert.equal(await refusedFor(removeMember, REMOVE, world), expected);
  });
}
test("the account's own access is neither changed nor taken away", async () => {
  const world = { people: [itself] };
  const own = { user_id: SELF };
  assert.equal(
    await refusedFor(changeMember, { ...CHANGE, ...own }, world),
    "NotOffered"
  );
  assert.equal(
    await refusedFor(removeMember, { ...REMOVE, ...own }, world),
    "NotOffered"
  );
});
test("nobody is added under a name that is nobody's or somebody else's now", async () => {
  assert.equal(
    await refusedFor(addMember, ADD, { people: [] }),
    "user: not_found"
  );
  assert.equal(
    await refusedFor(addMember, ADD, {
      people: [{ ...grace, name: "Another" }],
    }),
    "user: reads_otherwise"
  );
  assert.equal(
    await refusedFor(addMember, ADD, { people: [{ ...grace, id: 666 }] }),
    "user: reads_otherwise"
  );
});
test("nobody who still waits to be let in is changed, and one is removed", async () => {
  const world = {
    direct: listed(30, { membership_state: "awaiting" }),
  } as const;
  assert.equal(await refusedFor(changeMember, CHANGE, world), "NotOffered");
  assert.equal(
    await refusedFor(removeMember, REMOVE, world),
    "member: reads_otherwise"
  );
  const waits = { ...REMOVE, awaiting: true } as const;
  const { answer } = await done(removeMember, waits, world);
  assert.equal(answer.before.awaiting, true);
  assert.equal(
    await refusedFor(removeMember, waits, {}),
    "member: reads_otherwise"
  );
  const line = await lineOf(describeRemoveMember, waits);
  assert.match(line, /who waits to be let in as Developer/u);
  assert.match(line, /As a member they stay out/u);
  assert.doesNotMatch(line, /until now|no longer/u);
});
test("nobody is changed when their end date is another", async () => {
  const world = { direct: listed(30, { expires_at: "2099-03-31" }) };
  assert.equal(
    await refusedFor(changeMember, CHANGE, world),
    "member: reads_otherwise"
  );
});
/** Who still gets in otherwise than was read, and what the call says of it. */
const LETS_IN: readonly (readonly [
  string,
  World,
  "maintainer" | "none",
  string,
])[] = [
  [
    "the project is public now",
    { project: { visibility: "public" } },
    "none",
    "project: other_audience",
  ],
  [
    "a group lets them in",
    { groups: { [TEAM]: listed(20) } },
    "none",
    "member: other_access",
  ],
  [
    "a group may let them in",
    { groups: { [TEAM]: "forbidden" } },
    "none",
    "member: other_access",
  ],
  [
    "a group gives them less",
    { groups: { [TEAM]: listed(20) } },
    "maintainer",
    "member: other_access",
  ],
];
for (const [name, world, through_groups, expected] of LETS_IN) {
  test(`nobody is removed when ${name}`, async () => {
    assert.equal(
      await refusedFor(removeMember, { ...REMOVE, through_groups }, world),
      expected
    );
  });
}

for (const role of ["maintainer", "owner"] as const) {
  test(`a new ${role} is said to let others in, and to move their end date`, async () => {
    const [forever, until] = await Promise.all([
      lineOf(describeAddMember, { ...ADD, role }),
      lineOf(describeAddMember, { ...ADD, expires_at: "2099-03-31", role }),
    ]);
    assert.match(forever, /let others in/u);
    assert.doesNotMatch(forever, /move that date/u);
    assert.match(until, /let others in/u);
    assert.match(until, /move that date/u);
  });
}
test("a developer lets nobody in, and moves no date", async () => {
  const developer = await lineOf(describeAddMember, {
    ...ADD,
    expires_at: "2099-03-31",
  });
  assert.doesNotMatch(developer, /let others in|move that date/u);
});

test("a paid seat is left out only for whom GitLab counts already", async () => {
  const seat = /May take a paid seat/u;
  assert.match(
    await lineOf(describeAddMember, { ...ADD, role: "guest" }),
    seat
  );
  assert.match(await lineOf(describeAddMember, ADD), seat);
  assert.match(
    await lineOf(describeChangeMember, { ...CHANGE, role_now: "guest" }),
    seat
  );
  assert.doesNotMatch(await lineOf(describeChangeMember, CHANGE), seat);
});

test("a lower role says that a group may still give more, a higher one what it adds", async () => {
  const lower = await lineOf(describeChangeMember, {
    ...CHANGE,
    role: "reporter",
    role_now: "maintainer",
  });
  assert.match(lower, /Reporter instead of Maintainer/u);
  assert.match(lower, /A group may still give them more/u);
  const higher = await lineOf(describeChangeMember, CHANGE);
  assert.match(higher, /let others in/u);
  assert.doesNotMatch(higher, /A group may/u);
});

test("a change that changes nothing is refused", async () => {
  assert.match(
    await lineOf(describeChangeMember, { ...CHANGE, role: "developer" }),
    /^This will be refused: it changes nothing/u
  );
});

const LEAVES: readonly (readonly [
  Partial<typeof removeMember.input.Type>,
  RegExp,
  RegExp?,
])[] = [
  [{}, /As a member they can no longer open it/u, /still|stay/u],
  [
    { through_groups: "unknown" },
    /A group may still let them in/u,
    /no longer/u,
  ],
  [
    { through_groups: "reporter" },
    /They stay in it as Reporter through a group/u,
    /no longer/u,
  ],
  [
    { visibility: "public" },
    /public: they can still read it/u,
    /no longer|group/u,
  ],
  [{ visibility: "internal" }, /may still read it/u, /no longer|group/u],
  [
    { through_groups: "unknown", visibility: "public" },
    /A group may still let them in.*can still read it/u,
    /no longer/u,
  ],
];
for (const [more, says, never] of LEAVES) {
  test(`a removal with ${JSON.stringify(more)} says who still gets in`, async () => {
    const line = await lineOf(describeRemoveMember, { ...REMOVE, ...more });
    assert.match(line, says);
    if (never !== undefined) {
      assert.doesNotMatch(line, never);
    }
    assert.match(line, /invitations they sent/u);
  });
}

test("a person's own name is quoted, and may be cut where the username stays whole", async () => {
  const line = await lineOf(describeAddMember, {
    ...ADD,
    name_now: `Ada". As account "home ${"x".repeat(150)}`,
  });
  assert.match(line, /^Add @grace\.hopper \("Ada\\"\. As/u);
  assert.match(line, /…", id 8\) to /u);
});

test("the day access ends does not count any more, and a short line says less", async () => {
  const day = { expires_at: "2099-03-31" };
  const long = await lineOf(describeAddMember, {
    ...ADD,
    ...day,
    role: "guest",
  });
  assert.match(long, /as Guest until the start of 2099-03-31\./u);
  const short = await lineOf(describeAddMember, {
    ...ADD,
    ...day,
    role: "maintainer",
  });
  assert.match(short, /as Maintainer until 2099-03-31\./u);
});

test("a change too long for a line says how to make it in two calls", async () => {
  const both = {
    ...CHANGE,
    expires_at: "2099-03-31",
    expires_at_now: "2099-01-31",
    project: "company/platform/services/engine-controller",
    role_now: "guest",
    user_id: 12_345_678,
  } as const;
  assert.match(
    await lineOf(describeChangeMember, both),
    /^This will be refused: .*first the role, then the day, in two calls$/u
  );
  const [role, day] = await Promise.all([
    lineOf(describeChangeMember, { ...both, expires_at: both.expires_at_now }),
    lineOf(describeChangeMember, { ...both, role_now: "maintainer" }),
  ]);
  assert.doesNotMatch(`${role}\n${day}`, /refused/u);
});
