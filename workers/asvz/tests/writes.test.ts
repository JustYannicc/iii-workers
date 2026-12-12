// What changes something at ASVZ is marked as a write for the rules, with its account; and what
// would spend money refuses, sending nothing, whatever any rule or mode allows: the worker has no
// way to pay, and no person's recorded allow to pay with.
import assert from "node:assert/strict";
import { test } from "node:test";

import { call } from "iii-effect";

import {
  describeEnrol,
  describeProfileUpdate,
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
import { lesson, ok, standIn } from "./support.ts";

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

await test("every function that changes something at ASVZ is a write, for the account it names", () => {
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

await test("nothing that would spend money is sent: paid courses, membership renewal, a lesson that is a course", async () => {
  const { run, sent } = standIn(() => ok(lesson({ webRegistrationType: 1 })));
  const course = await run(call(registerForCourse, { class_id: 710_001 }));
  const renewal = await run(call(renewMembership, {}));
  const courseLesson = await run(call(enrol, { lesson_id: 800_001 }));
  assert.ok(course._tag === "Failure" && course.failure instanceof NotOffered);
  assert.ok(
    renewal._tag === "Failure" && renewal.failure instanceof NotOffered
  );
  assert.ok(
    courseLesson._tag === "Failure" &&
      courseLesson.failure instanceof NotEnrollable
  );
  // Only the course lesson's own page was read; nothing was posted or put.
  assert.deepEqual(
    sent.map(({ method, path }) => `${method} ${path}`),
    ["GET /Lessons/800001"]
  );
});

await test("each free write names the one line the approval card shows, and that line says what it does", async () => {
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
  const enrolling = await run(
    call(describeEnrol, {
      arguments: { account: "personal", lesson_id: 800_001 },
    })
  );
  assert.ok(enrolling._tag === "Success");
  assert.match(
    enrolling.success.summary,
    /^Enrol ASVZ account personal in lesson 800001 .*suspension$/u
  );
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
