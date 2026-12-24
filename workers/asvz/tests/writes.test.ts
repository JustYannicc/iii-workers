// What changes something at ASVZ is marked as a write for the rules, with its account; and what
// would spend money refuses, sending nothing, whatever any rule or mode allows: the worker has no
// way to pay, and no person's recorded allow to pay with.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { unshownFields } from "person-approval/testing";
import { test } from "vitest";

import {
  describeCourse,
  describeEnrol,
  describeLeaveWaitlist,
  describePicture,
  describeProfileUpdate,
  describeRenewal,
  describeWithdraw,
  enrol,
  getLesson,
  leaveWaitlist,
  listEnrolments,
  NotEnrollable,
  NotOffered,
  profilePicture,
  registerForCourse,
  renewMembership,
  requestInsuranceConfirmation,
  updateProfile,
  withdraw,
} from "../src/contracts.ts";
import {
  FACTS,
  fromAgent,
  lesson,
  ok,
  SESSION,
  standIn,
  WITHDRAWAL,
} from "./support.ts";

const PRICE = { amount: "120.00", currency: "CHF" };
const COURSE = { class_id: 710_001, price: PRICE, title: "Climbing Course" };
const RENEWAL = { membership: "Student", price: PRICE };

interface Write {
  readonly id: string;
  readonly readOnly?: boolean | undefined;
  readonly guarding?:
    | {
        // oxlint-disable-next-line typescript/method-signature-style -- a method's parameter is bivariant, so every contract fits whatever else its input holds.
        facts(input: { readonly account?: string }): unknown;
      }
    | undefined;
}

const writes: readonly Write[] = [
  enrol,
  withdraw,
  updateProfile,
  profilePicture,
  leaveWaitlist,
  requestInsuranceConfirmation,
  registerForCourse,
  renewMembership,
];

test("every function that changes something at ASVZ is a write, for the account it names", () => {
  for (const contract of writes) {
    const facts = contract.guarding?.facts({ account: "personal" });
    assert.deepEqual(
      facts,
      { account: "personal", effect: "write" },
      contract.id
    );
    assert.notEqual(contract.readOnly, true, contract.id);
  }
  for (const contract of [getLesson, listEnrolments]) {
    assert.equal(contract.readOnly, true, contract.id);
  }
});

test("nothing that would spend money is sent: paid courses, membership renewal, a lesson that is a course", async () => {
  const { gate, run, sent } = standIn(() =>
    ok(lesson({ webRegistrationType: 1 }))
  );
  const course = await run(call(registerForCourse, COURSE));
  const renewal = await run(call(renewMembership, RENEWAL));
  // Even with the person's allow, a lesson that is a course is not enrolled in.
  gate.allow(enrol, FACTS, SESSION);
  const courseLesson = await run(call(enrol, FACTS, fromAgent));
  assert.ok(course._tag === "Failure" && course.failure instanceof NotOffered);
  assert.ok(
    renewal._tag === "Failure" && renewal.failure instanceof NotOffered
  );
  assert.ok(
    courseLesson._tag === "Failure" &&
      courseLesson.failure instanceof NotEnrollable
  );
  // The session check and the lesson read are the only requests.
  assert.deepEqual(
    sent.map(({ method, path }) => `${method} ${path}`),
    ["GET /Lessons/800001/MyEnrollment", "GET /Lessons/800001"]
  );
});

test("each write names the function that writes its line for the approval card", () => {
  for (const contract of [
    enrol,
    withdraw,
    updateProfile,
    profilePicture,
    leaveWaitlist,
    requestInsuranceConfirmation,
    registerForCourse,
    renewMembership,
  ]) {
    assert.equal(contract.approvalDescribe, `${contract.id}::describe`);
  }
});

const lineOf = async <I>(
  describe: FunctionSpec<
    { readonly arguments: I },
    { readonly summary: string },
    never
  >,
  input: I
) => {
  const { run } = standIn(() => ok({}));
  const result = await run(call(describe, { arguments: input }));
  assert.ok(result._tag === "Success");
  assert.ok(result.success.summary.length <= 256, result.success.summary);
  return result.success.summary;
};

interface Shown<I> {
  readonly crowd?: Partial<I>;
  readonly held?: Readonly<Record<string, string>>;
  readonly plain: I;
  readonly samples: readonly Partial<I>[];
}

/** Every field is in the line, each change of one on its own changes it, and `crowd` hides none. */
const showsEach = async <I extends object, O, E>(
  contract: FunctionSpec<I, O, E>,
  describe: Parameters<typeof lineOf<I>>[0],
  { crowd = {}, held = {}, plain, samples }: Shown<I>
) => {
  assert.deepEqual(
    await unshownFields({
      contract,
      crowd,
      held,
      lineOf: async (input) => await lineOf(describe, input),
      plain,
      samples,
    }),
    []
  );
};

test("the lines of a place in a lesson quote what it is called, and say each field", async () => {
  assert.equal(
    await lineOf(describeEnrol, FACTS),
    'Enrol in the ASVZ lesson "Strength Basics", "Tue 15 Dec 2026, 08:00", at "Sport Centre East". Not attending counts toward a suspension. ASVZ forbids booking by bots and can suspend for it. As account "personal" (800001)'
  );
  const windows = await Promise.all(
    [null, "2000-01-01T00:00:00+01:00", "2999-01-01T00:00:00+01:00"].map(
      async (cancel_until) =>
        await lineOf(describeWithdraw, { ...WITHDRAWAL, cancel_until })
    )
  );
  assert.deepEqual(
    windows.map((said) => said.split(' at "Sport Centre East". ')[1]),
    [
      'ASVZ does not say until when it takes a withdrawal, so this one may count toward a suspension. As account "personal" (800001)',
      'ASVZ took withdrawals until "Sat 1 Jan 2000, 00:00": it refuses this one, and not attending counts toward a suspension. As account "personal" (800001)',
      'ASVZ takes withdrawals until "Tue 1 Jan 2999, 00:00". As account "personal" (800001)',
    ]
  );
  const held = {
    lesson_id: "the title, start and place, which have to be its",
  };
  const crowd = { place: "Hall ".repeat(60), title: "Strength ".repeat(60) };
  const samples = [
    { account: "other" },
    { place: "Sport Centre West" },
    { starts: "2026-12-16T08:00:00+01:00" },
    { title: "Strength Advanced" },
  ];
  await showsEach(enrol, describeEnrol, { held, plain: FACTS, samples });
  await showsEach(withdraw, describeWithdraw, {
    held,
    plain: WITHDRAWAL,
    samples: [
      ...samples,
      { cancel_until: null },
      { cancel_until: "2000-01-01T00:00:00+01:00" },
    ],
  });
  // Long names are cut where it can be seen, and what follows them stays.
  assert.match(
    await lineOf(describeEnrol, { ...FACTS, ...crowd }),
    /^Enrol in the ASVZ lesson "Strength .*…", .*…"\. Not attending counts .* can suspend for it\. As account "personal"/u
  );
});

test("the lines of the account's changes say each field, before and after", async () => {
  const phone = { field: "phone", now: "+00 1", to: "+00 2" };
  const kept = { field: "email", text: "member@example.com" };
  const changing = { account: "personal", changes: [phone] };
  assert.equal(
    await lineOf(describeProfileUpdate, changing),
    'Change the ASVZ profile: "phone" from "+00 1" to "+00 2". As account "personal"'
  );
  assert.equal(
    await lineOf(describeProfileUpdate, {
      changes: [
        { field: "newsletter", now: true, to: false },
        { field: "phone", now: "+00 1", to: null },
      ],
      kept,
    }),
    'Change the ASVZ profile whose "email" is "member@example.com": "newsletter" from yes to no; "phone" is emptied, it was "+00 1". As default account'
  );
  await showsEach(updateProfile, describeProfileUpdate, {
    plain: changing,
    samples: [
      { account: "other" },
      { changes: [{ ...phone, field: "fax" }] },
      { changes: [{ ...phone, now: null }] },
      { changes: [{ ...phone, to: "+00 3" }] },
      { changes: [phone, { field: "city", now: "A", to: "B" }] },
      { changes: [phone, { field: "city", now: "A", to: "" }] },
      { changes: [phone, { field: "news", now: "yes", to: 5 }] },
      { changes: [phone, { field: "news", now: true, to: 5 }] },
      { changes: [phone, { field: "news", now: true, to: "5" }] },
      { kept },
      { kept: { ...kept, field: "mail" } },
      { kept: { ...kept, text: "other@example.com" } },
    ],
  });
  const leaving = {
    account: "personal",
    registration_id: "a1b2c3",
    starts: "2027-01-06T19:00:00+01:00",
    title: "Climbing Course",
  };
  assert.equal(
    await lineOf(describeLeaveWaitlist, leaving),
    'Leave the ASVZ waiting list for "Climbing Course", which starts 2027-01-06 18:00 UTC. ASVZ then no longer emails when a place is free. This worker cannot join the list again. As account "personal" (a1b2c3)'
  );
  await showsEach(leaveWaitlist, describeLeaveWaitlist, {
    crowd: { title: "Climbing ".repeat(60) },
    held: { registration_id: "the title and start, which have to be its" },
    plain: leaving,
    samples: [
      { account: "other" },
      { starts: null },
      { starts: "2027-01-07T19:00:00+01:00" },
      { title: null },
      { title: "Sailing Course" },
    ],
  });
  await showsEach(profilePicture, describePicture, {
    plain: { account: "personal" },
    samples: [{ account: "other" }],
  });
  const dearer = { price: { amount: "130.00", currency: "CHF" } };
  const abroad = { price: { amount: "120.00", currency: "EUR" } };
  assert.equal(
    await lineOf(describeCourse, COURSE),
    'Register for the ASVZ course "Climbing Course" and pay "120.00 CHF". As default account (710001)'
  );
  await showsEach(registerForCourse, describeCourse, {
    crowd: { title: "Climbing ".repeat(60) },
    held: { class_id: "the course's title; the id is in the call" },
    plain: { account: "personal", ...COURSE },
    samples: [
      { account: "other" },
      { title: "Sailing Course" },
      dearer,
      abroad,
    ],
  });
  await showsEach(renewMembership, describeRenewal, {
    crowd: { membership: "Student ".repeat(60) },
    plain: { account: "personal", ...RENEWAL },
    samples: [{ account: "other" }, { membership: "Staff" }, dearer, abroad],
  });
});
