// Inviting somebody by mail and answering who asked to get in: what GitLab took is looked at again, since
// it answers "success" and "created" also where it did something else, or nothing.
import assert from "node:assert/strict";

import type { Answer, Sent } from "connect/testing";
import { wentTo } from "connect/testing";
import { Predicate, Schema } from "effect";
import { call } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { test } from "vitest";

import {
  approveRequest,
  createInvitation,
  deleteInvitation,
  denyRequest,
  describeApproveRequest,
  describeCreateInvitation,
  describeDeleteInvitation,
  describeDenyRequest,
  NotWhatWasApproved,
} from "../src/contracts.ts";
import { lineOf } from "./change.ts";
import { fromSession, gate, gitlab, ok, SESSION, user } from "./fixtures.ts";
import { grace, GRACE, listed, P } from "./members-world.ts";

const INVITE = {
  email: "Grace@Example.com",
  expires_at: null,
  project: "team/engine",
  role: "developer",
} as const;
const ASKED = {
  name_now: "Grace Hopper",
  project: "team/engine",
  user_id: GRACE,
  username: "grace.hopper",
} as const;
const APPROVE = { ...ASKED, role: "developer" } as const;
const missing: Answer = { body: { message: "404 Not found" }, status: 404 };
const failing: Answer = { body: {}, status: 500 };
const SUCCESS = { body: { status: "success" }, status: 201 };
const invitation = { access_level: 30, invite_email: "grace@example.com" };

interface World {
  readonly answers?: Answer;
  /** Who GitLab finds in the project by that address. */
  readonly found?: Answer;
  readonly asked?: readonly (typeof grace)[];
  /** The invitations of that address before and after the call. */
  readonly invited?: readonly [Answer, Answer];
  /** Her row in the project after the call. */
  readonly member?: Answer;
  readonly people?: readonly (typeof grace)[];
}
const approved = async <I, O, E>(
  contract: FunctionSpec<I, O, E>,
  input: I,
  world: World = {}
) => {
  gate.clear();
  gate.allow(contract, input, SESSION);
  const isDone = { yet: false };
  const { run, sent } = gitlab(({ method, path }: Sent) => {
    if (method !== "GET") {
      isDone.yet = true;
      return world.answers ?? SUCCESS;
    }
    const [before, after] = world.invited ?? [ok([]), ok([invitation])];
    const answers = new Map<string, Answer>([
      ["/api/v4/user", ok({ ...user, email: "Ada@example.com" })],
      ["/api/v4/user/emails", ok([{ email: "ada.l@example.com", id: 1 }])],
      ["/api/v4/users", ok(world.people ?? [grace])],
      [`${P}/access_requests`, ok(world.asked ?? [grace])],
      [`${P}/members`, world.found ?? ok([])],
      [`${P}/invitations`, isDone.yet ? after : before],
      [`${P}/members/${GRACE}`, world.member ?? ok(listed(30))],
    ]);
    return answers.get(path) ?? missing;
  });
  const result = await run(call(contract, input, fromSession));
  return {
    result,
    writes: sent.filter(({ method }) => method !== "GET"),
  };
};
const done = async <I, O, E>(
  contract: FunctionSpec<I, O, E>,
  input: I,
  world: World = {}
) => {
  const { result, writes } = await approved(contract, input, world);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return { answer: result.success, writes };
};
const refusedFor = async <I, O, E>(
  contract: FunctionSpec<I, O, E>,
  input: I,
  world: World
) => {
  const { result, writes } = await approved(contract, input, world);
  assert.ok(result._tag === "Failure", JSON.stringify(result));
  assert.deepEqual(writes, []);
  assert.ok(result.failure instanceof NotWhatWasApproved);
  return `${result.failure.what}: ${result.failure.reason}`;
};

test("an address is invited in small letters, in the role and until the day given", async () => {
  const { answer, writes } = await done(createInvitation, {
    ...INVITE,
    expires_at: "2099-03-31",
  });
  assert.deepEqual(answer, { outcome: "invited" });
  assert.deepEqual(writes.map(wentTo), [`POST ${P}/invitations`]);
  assert.deepEqual(writes[0]?.body, {
    access_level: 30,
    email: "grace@example.com",
    expires_at: "2099-03-31",
  });
});

const BECAME: readonly (readonly [string, World, string, RegExp?])[] = [
  ["an account has the address", { invited: [ok([]), ok([])] }, "has_account"],
  [
    "GitLab keeps another role",
    { invited: [ok([]), ok([{ ...invitation, access_level: 10 }])] },
    "not_done",
    /another role/u,
  ],
  ["GitLab cannot be asked again", { invited: [ok([]), failing] }, "unknown"],
  [
    "an administrator has to agree",
    {
      answers: {
        body: {
          queued_users: { "grace@example.com": "Request queued" },
          status: "success",
        },
        status: 201,
      },
    },
    "not_done",
    /administrator/u,
  ],
  [
    "GitLab says no with a 201",
    {
      answers: {
        body: {
          message: { "grace@example.com": "words of the service" },
          status: "error",
        },
        status: 201,
      },
    },
    "not_done",
    /did not take it/u,
  ],
];
for (const [name, world, outcome, why] of BECAME) {
  test(`an invitation where ${name} is ${outcome}`, async () => {
    const { answer } = await done(createInvitation, INVITE, world);
    assert.equal(answer.outcome, outcome);
    assert.match(answer.why_not ?? "", why ?? /^$/u);
    assert.doesNotMatch(answer.why_not ?? "", /words of the service/u);
  });
}

for (const email of [
  "ada@example.com",
  "ADA.L@example.com",
  "7-ada@example.com",
]) {
  test(`${email}, the account's own, is not invited`, async () => {
    const { result, writes } = await approved(createInvitation, {
      ...INVITE,
      email,
    });
    assert.ok(result._tag === "Failure");
    assert.ok(Predicate.isTagged(result.failure, "NotOffered"));
    assert.deepEqual(writes, []);
  });
}
const isPlain = (email: string) =>
  Schema.is(createInvitation.input)({ ...INVITE, email });
for (const name of ["o'brien", "ada+work", "ada_l", "7ada"]) {
  test(`${name} is a plain name for an address`, () => {
    assert.ok(isPlain(`${name}@example.com`));
  });
}
for (const domain of [
  "mail.example.com",
  "xn--bcher-kva.example.com",
  "example.xn--p1ai",
]) {
  test(`${domain} is a plain domain for an address`, () => {
    assert.ok(isPlain(`ada@${domain}`));
  });
}

test("somebody in the project is not invited by their public address: their role would be replaced", async () => {
  const { result, writes } = await approved(createInvitation, INVITE, {
    found: ok([listed(40)]),
  });
  assert.ok(result._tag === "Failure");
  assert.deepEqual(writes, []);
  assert.ok(Predicate.isTagged(result.failure, "NotOffered"));
  assert.match(
    JSON.stringify(result.failure),
    /finds @grace\.hopper by that address.*gitlab::member::update/u
  );
});
test("nobody is invited when GitLab does not say who has the address", async () => {
  const { result, writes } = await approved(createInvitation, INVITE, {
    found: { body: {}, status: 403 },
  });
  assert.ok(result._tag === "Failure");
  assert.deepEqual(writes, []);
});

test("an address that is invited already is not invited again", async () => {
  const invited = [ok([invitation]), ok([invitation])] as const;
  assert.equal(
    await refusedFor(createInvitation, INVITE, { invited }),
    "invitation: other_state"
  );
});

for (const email of [
  "a@example.com,b@example.com",
  "a b@example.com",
  "a@example.com/x",
  '"a. As account home"@example.com',
  "a@example",
  "ä@example.com",
]) {
  test(`${JSON.stringify(email)} is no one plain address`, () => {
    assert.ok(!Schema.is(createInvitation.input)({ ...INVITE, email }));
  });
}

const TAKE_BACK = {
  email: "grace@example.com",
  project: "team/engine",
  role_now: "developer",
} as const;
test("an invitation is taken back as GitLab lists it, and only in the role that was read", async () => {
  const kept = { ...invitation, invite_email: "Grace@example.com" };
  const { answer, writes } = await done(deleteInvitation, TAKE_BACK, {
    invited: [ok([kept]), ok([])],
  });
  assert.deepEqual(answer, { deleted: true });
  assert.deepEqual(writes.map(wentTo), [
    `DELETE ${P}/invitations/Grace%40example.com`,
  ]);
  assert.equal(
    await refusedFor(deleteInvitation, TAKE_BACK, {
      invited: [ok([]), ok([])],
    }),
    "invitation: not_found"
  );
  assert.equal(
    await refusedFor(
      deleteInvitation,
      { ...TAKE_BACK, role_now: "guest" },
      { invited: [ok([invitation]), ok([])] }
    ),
    "invitation: reads_otherwise"
  );
});

test("who asked is let in with the role given, which GitLab would otherwise choose", async () => {
  const { answer, writes } = await done(approveRequest, APPROVE);
  assert.deepEqual(answer, {
    added: true,
    member: { ...grace, expires_at: null, role: "developer" },
  });
  assert.deepEqual(writes.map(wentTo), [
    `PUT ${P}/access_requests/${GRACE}/approve`,
  ]);
  assert.deepEqual(writes[0]?.body, { access_level: 30 });
});

const NOT_IN: readonly (readonly [string, World, RegExp])[] = [
  [
    "is not in the project after",
    { answers: { body: null, status: 201 }, member: missing },
    /did not let them in/u,
  ],
  ["is a guest instead", { member: ok(listed(10)) }, /another role/u],
  [
    "cannot be looked up",
    { member: failing },
    /could not be asked.*gitlab::member::view/u,
  ],
  [
    "waits for a seat",
    { member: ok(listed(30, { membership_state: "awaiting" })) },
    /waits/u,
  ],
];
for (const [name, world, why] of NOT_IN) {
  test(`somebody approved who ${name} is not said to be in as asked`, async () => {
    const { answer } = await done(approveRequest, APPROVE, world);
    assert.equal(answer.added, false);
    assert.match(answer.why_not ?? "", why);
  });
}

test("who asked is turned down, by the id their name has", async () => {
  const { answer, writes } = await done(denyRequest, ASKED);
  assert.deepEqual(answer, { denied: true });
  assert.deepEqual(writes.map(wentTo), [
    `DELETE ${P}/access_requests/${GRACE}`,
  ]);
});

test("an approval made again for somebody who is in says how they stand, and sends nothing", async () => {
  const again = await done(approveRequest, APPROVE, { asked: [] });
  assert.deepEqual(again.writes, []);
  assert.equal(again.answer.added, true);
  const other = await done(approveRequest, APPROVE, {
    asked: [],
    member: ok(listed(20)),
  });
  assert.deepEqual(other.writes, []);
  assert.equal(other.answer.added, false);
  assert.equal(other.answer.member?.role, "reporter");
});

const OTHERWISE: readonly (readonly [string, World, string])[] = [
  [
    "they do not ask any more",
    { asked: [], member: missing },
    "access request: not_found",
  ],
  ["the username is nobody's now", { people: [] }, "user: not_found"],
  [
    "the username is somebody else's now",
    { people: [{ ...grace, name: "Another" }] },
    "user: reads_otherwise",
  ],
  [
    "the username and the name are somebody else's now",
    { people: [{ ...grace, id: 666 }] },
    "user: reads_otherwise",
  ],
];
for (const [name, world, expected] of OTHERWISE) {
  test(`nobody is let in or turned down when ${name}`, async () => {
    assert.equal(await refusedFor(approveRequest, APPROVE, world), expected);
    assert.equal(await refusedFor(denyRequest, ASKED, world), expected);
  });
}

const LONG = "company/platform/services/engine-controller";
const DAY = "2099-03-31";
for (const [role, project, expires_at] of [
  ["guest", LONG, DAY],
  ["developer", LONG, DAY],
  ["maintainer", LONG, null],
  ["owner", LONG, null],
  ["maintainer", "company/platform/engine", DAY],
  ["owner", "company/platform/engine", DAY],
  ["guest", "team/engine", null],
] as const) {
  test(`an invitation as ${role} to ${project} until ${expires_at} says whom it lets in, and that a role is replaced`, async () => {
    const line = await lineOf(describeCreateInvitation, {
      ...INVITE,
      account: "work-gitlab",
      email: "grace.hopper@example.com",
      expires_at,
      project,
      role,
    });
    assert.doesNotMatch(line, /^This will be refused/u);
    assert.match(line, /link.*(?:gets in|lets anybody in)/iu);
    assert.match(line, /that address.*role/iu);
    assert.match(line, /resets|(?:in place|instead) of its own/iu);
    assert.match(line, /May take a paid seat/iu);
  });
}
/** Each host, what stands behind an address at it, and how a line without room for that has the address. */
const ODD = [
  [
    "xn--exmple-4nf.com",
    'READS AS "ex\u0430mple.com", CYRILLIC \u0430',
    'ex\u0430mple.com" (CYRILLIC \u0430)',
  ],
  [
    "xn--exmple-cua.com",
    'READS AS "ex\u00E4mple.com", with \u00E4',
    'ex\u00E4mple.com"',
  ],
] as const;
test.each(ODD)("both lines say what %s reads as", async (host, said, short) => {
  const email = `ada@${host}`;
  const back = await lineOf(describeDeleteInvitation, { ...TAKE_BACK, email });
  assert.ok(back.includes(`"${email}" (${said})`), back);
  // An invitation says more, so its line has room for the letters alone.
  const invited = await Promise.all(
    [
      { role: "guest" as const },
      { account: "work-gitlab", project: LONG, role: "maintainer" as const },
    ].map(
      async (more) =>
        await lineOf(describeCreateInvitation, { ...INVITE, ...more, email })
    )
  );
  for (const line of invited) {
    assert.doesNotMatch(line, /^This will be refused/u);
    assert.ok(line.includes(`"ada@${short}`), line);
    assert.ok(!line.includes(host), line);
  }
});
test("an invitation too long for a line says how to say less", async () => {
  const line = await lineOf(describeCreateInvitation, {
    ...INVITE,
    account: "work-gitlab",
    email: "grace.hopper@example.com",
    expires_at: DAY,
    project: LONG,
    role: "maintainer",
  });
  assert.match(
    line,
    /^This will be refused: .*invite with no end or in a lower role/u
  );
});
test("taking an invitation back says that nobody is told, and turning down that they can ask again", async () => {
  assert.match(
    await lineOf(describeDeleteInvitation, TAKE_BACK),
    /not tell them/u
  );
  assert.match(await lineOf(describeDenyRequest, ASKED), /can ask again/u);
});

test("letting in who asked says what they can do, and that there is no end", async () => {
  const line = await lineOf(describeApproveRequest, {
    ...APPROVE,
    role: "owner",
  });
  assert.match(line, /who asked for it/u);
  assert.match(line, /as Owner with no end/u);
  assert.match(line, /let others in/u);
  assert.match(line, /May take a paid seat/u);
});
