// The rest of a member's account: the profile, a live stream, the course waitlist and the
// health-insurer confirmation, each as the call ASVZ's app makes.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import {
  AsvzUnavailable,
  ConfirmationRefused,
  getLivestream,
  getProfile,
  leaveWaitlist,
  listWaitlist,
  NotOffered,
  NotOnWaitlist,
  profilePicture,
  requestInsuranceConfirmation,
  UnknownProfileField,
  updateProfile,
} from "../src/contracts.ts";
import { ok, standIn } from "./support.ts";

const profile = {
  city: "Exampletown",
  email: "member@example.com",
  firstName: "Alex",
  lastName: "Example",
  phone: "+00 00 000 00 00",
};

test("the profile is read as ASVZ keeps it", async () => {
  const { run, sent } = standIn(() => ok(profile));
  const result = await run(call(getProfile, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.profile, profile);
  assert.equal(sent[0]?.path, "/MemberPerson");
});

test("a profile change reads the profile, changes the named fields and sends the whole back", async () => {
  const { run, sent } = standIn((request) =>
    request.method === "PUT" ? ok({ data: request.body }) : ok(profile)
  );
  const result = await run(
    call(updateProfile, { changes: { phone: "+00 11 111 11 11" } })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const put = sent.find((request) => request.method === "PUT");
  assert.deepEqual(put?.body, { ...profile, phone: "+00 11 111 11 11" });
  assert.equal(put?.path, "/MemberPerson");
});

test("a profile change naming a field the profile does not have changes nothing", async () => {
  const { run, sent } = standIn(() => ok(profile));
  const result = await run(call(updateProfile, { changes: { nickname: "A" } }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof UnknownProfileField
  );
  assert.deepEqual(result.failure.fields, ["nickname"]);
  assert.ok(!sent.some((request) => request.method === "PUT"));
});

test("the profile picture refuses and says what it needs", async () => {
  const { run, sent } = standIn(() => ok({}));
  const result = await run(call(profilePicture, {}));
  assert.ok(result._tag === "Failure" && result.failure instanceof NotOffered);
  assert.deepEqual(sent, []);
});

test("a lesson's live stream says whether it is live, with what ASVZ answered", async () => {
  const { run, sent } = standIn(() =>
    ok({
      showBeforeStartInSeconds: 600,
      status: 2,
      url: "https://stream.example.com/1",
    })
  );
  const result = await run(call(getLivestream, { lesson_id: 800_001 }));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.state, "live");
  assert.equal(result.success.details.url, "https://stream.example.com/1");
  assert.equal(sent[0]?.path, "/Lessons/800001/livestream");
});

test("the course waitlist, and leaving it as the waitlist page does", async () => {
  const { run, sent } = standIn((request) =>
    request.method === "PUT"
      ? ok({ data: { status: 93 } })
      : ok([
          {
            availablePositions: 2,
            eventEnd: "2027-01-20T21:00:00+01:00",
            eventId: 710_001,
            eventName: "Climbing Course",
            eventStart: "2027-01-06T19:00:00+01:00",
            id: "a1b2c3",
            sportName: "Climbing",
          },
        ])
  );
  const listed = await run(call(listWaitlist, {}));
  assert.ok(listed._tag === "Success");
  assert.deepEqual(listed.success.waiting[0], {
    class_id: 710_001,
    ends: "2027-01-20T21:00:00+01:00",
    free_places: 2,
    id: "a1b2c3",
    sport: "Climbing",
    starts: "2027-01-06T19:00:00+01:00",
    title: "Climbing Course",
  });
  const left = await run(call(leaveWaitlist, { registration_id: "a1b2c3" }));
  assert.ok(left._tag === "Success" && left.success.left);
  const put = sent.find((request) => request.method === "PUT");
  assert.equal(put?.path, "/Registrations/a1b2c3/Deleted");
  assert.equal(put?.body, undefined);
});

test("the health-insurer confirmation is asked for as the page does, and ASVZ's no is passed on", async () => {
  const granted = standIn((request) =>
    request.method === "GET" ? ok(profile) : ok({ responseType: 1 })
  );
  const result = await granted.run(
    call(requestInsuranceConfirmation, {
      include_details: true,
      membership_id: "m-1",
    })
  );
  assert.ok(result._tag === "Success" && result.success.requested);
  assert.deepEqual(
    granted.sent.map(({ body, method, path }) => ({ body, method, path })),
    [
      { body: undefined, method: "GET", path: "/MemberPerson" },
      {
        body: { includeDetails: true },
        method: "POST",
        path: "/Memberships/m-1/HealthInsuranceSummary/Request",
      },
    ]
  );
  const refused = standIn(() => ok({ responseType: 4 }));
  const no = await refused.run(
    call(requestInsuranceConfirmation, { membership_id: "m-1" })
  );
  assert.ok(no._tag === "Failure" && no.failure instanceof ConfirmationRefused);
  assert.match(no.failure.reason, /too many/u);
});

const waiting = [
  {
    eventEnd: "2027-01-20T21:00:00+01:00",
    eventId: 710_001,
    eventName: "Climbing Course",
    eventStart: "2027-01-06T19:00:00+01:00",
    id: "a1b2c3",
    sportName: "Climbing",
  },
];

test("an id that is not on the waitlist is refused, so a course registration is never cancelled", async () => {
  const { run, sent } = standIn(() => ok(waiting));
  const result = await run(
    call(leaveWaitlist, { registration_id: "course-reg-123" })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NotOnWaitlist
  );
  assert.ok(!sent.some((request) => request.method === "PUT"));
});

test("a gateway's error on a write is not ASVZ saying no: it may have happened", async () => {
  const gateway = { body: "bad gateway", status: 502 };
  const profileChange = standIn((request) =>
    request.method === "PUT" ? gateway : ok(profile)
  );
  const changed = await profileChange.run(
    call(updateProfile, { changes: { phone: "+00 11" } })
  );
  assert.ok(
    changed._tag === "Failure" && changed.failure instanceof AsvzUnavailable
  );
  const leaving = standIn((request) =>
    request.method === "PUT" ? gateway : ok(waiting)
  );
  const left = await leaving.run(
    call(leaveWaitlist, { registration_id: "a1b2c3" })
  );
  assert.ok(left._tag === "Failure" && left.failure instanceof AsvzUnavailable);
  const asking = standIn((request) =>
    request.method === "GET" ? ok(profile) : gateway
  );
  const asked = await asking.run(
    call(requestInsuranceConfirmation, { membership_id: "m-1" })
  );
  assert.ok(
    asked._tag === "Failure" && asked.failure instanceof AsvzUnavailable
  );
});

test("a profile change answers with what ASVZ keeps afterwards, and merges nested fields one by one", async () => {
  const withAddress = { ...profile, address: { street: "A 1", zip: "0000" } };
  let kept: unknown = withAddress;
  const { run, sent } = standIn((request) => {
    if (request.method === "PUT") {
      // ASVZ keeps the street but normalises it.
      kept = {
        ...withAddress,
        address: { street: "B 2 (checked)", zip: "0000" },
      };
      return ok({ data: kept });
    }
    return ok(kept);
  });
  const result = await run(
    call(updateProfile, { changes: { address: { street: "B 2" } } })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const put = sent.find((request) => request.method === "PUT");
  assert.deepEqual(put?.body, {
    ...withAddress,
    address: { street: "B 2", zip: "0000" },
  });
  assert.deepEqual(result.success.profile.address, {
    street: "B 2 (checked)",
    zip: "0000",
  });
  const nested = await run(
    call(updateProfile, { changes: { address: { floor: "3" } } })
  );
  assert.ok(
    nested._tag === "Failure" && nested.failure instanceof UnknownProfileField
  );
  assert.deepEqual(nested.failure.fields, ["address.floor"]);
});

test("no confirmation is requested when the member read fails", async () => {
  const stand = standIn(() => "lost");
  const result = await stand.run(
    call(requestInsuranceConfirmation, {
      account: "personal",
      membership_id: "m-1",
    })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof AsvzUnavailable
  );
  assert.deepEqual(
    stand.sent.map(({ method, path, account }) => [method, path, account]),
    [["GET", "/MemberPerson", "personal"]]
  );
});
