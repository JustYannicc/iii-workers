// What changes something at ASVZ is marked as a write for the rules, with its account; and what
// would spend money refuses, sending nothing, whatever any rule or mode allows: the worker has no
// way to pay, and no person's recorded allow to pay with.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import {
  describeEnrol,
  describeProfileUpdate,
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
  const course = await run(call(registerForCourse, { class_id: 710_001 }));
  const renewal = await run(call(renewMembership, {}));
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

test("each free write names the one line the approval card shows, and that line says what it does", async () => {
  for (const contract of [
    enrol,
    withdraw,
    updateProfile,
    leaveWaitlist,
    requestInsuranceConfirmation,
  ]) {
    assert.equal(contract.approvalDescribe, `${contract.id}::describe`);
  }
  const { run } = standIn(() => ok(lesson()));
  const enrolling = await run(call(describeEnrol, { arguments: FACTS }));
  assert.ok(enrolling._tag === "Success");
  assert.equal(
    enrolling.success.summary,
    "Enrol ASVZ account personal in Strength Basics, Tue 15 Dec 2026, 08:00, Sport Centre East (lesson 800001); not attending counts toward a suspension"
  );
  const unsaid = await run(
    call(describeWithdraw, {
      arguments: { ...WITHDRAWAL, cancel_until: null },
    })
  );
  assert.ok(unsaid._tag === "Success");
  assert.match(
    unsaid.success.summary,
    /^Withdraw ASVZ account personal from Strength Basics, Tue 15 Dec 2026, 08:00, .*; ASVZ does not say until when it takes a withdrawal, so this one may count toward a suspension$/u
  );
  const late = await run(
    call(describeWithdraw, {
      arguments: { ...WITHDRAWAL, cancel_until: "2000-01-01T00:00:00+01:00" },
    })
  );
  assert.ok(late._tag === "Success");
  assert.match(late.success.summary, /past ASVZ's withdrawal window/u);
  const changing = await run(
    call(describeProfileUpdate, {
      arguments: { changes: { phone: "000", street: "x" } },
    })
  );
  assert.ok(changing._tag === "Success");
  assert.equal(
    changing.success.summary,
    "Change phone, street in the profile of ASVZ account default"
  );
});
