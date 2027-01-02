// The rest of a member's account: the profile, a live stream, the course waitlist and the
// health-insurer confirmation, each as the call ASVZ's app makes.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { call } from "iii-effect";
import { defineFunction } from "iii-effect/contract";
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
  ProfileChanged,
  profilePicture,
  requestInsuranceConfirmation,
  UnknownProfileField,
  updateProfile,
} from "../src/contracts.ts";
import { fromAgent, ok, standIn } from "./support.ts";

const profile = {
  city: "Exampletown",
  email: "member@example.com",
  firstName: "Alex",
  lastName: "Example",
  phone: "+00 00 000 00 00",
};

const account = "personal";
/** The stand-in's waitlist entry, as asvz::registrations::waitlist gives it. */
const ENTRY = {
  registration_id: "a1b2c3",
  starts: "2027-01-06T19:00:00+01:00",
  title: "Climbing Course",
};

test("the profile is read as ASVZ keeps it", async () => {
  const { run, sent } = standIn(() => ok(profile));
  const result = await run(call(getProfile, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.profile, profile);
  assert.equal(sent[0]?.path, "/MemberPerson");
});

const NEW_PHONE = {
  field: "phone",
  now: profile.phone,
  to: "+00 11 111 11 11",
};

test("an approved profile change reads the profile, changes the named fields and sends the whole back", async () => {
  const { approved, sent } = standIn((request) =>
    request.method === "PUT" ? ok({ data: request.body }) : ok(profile)
  );
  const result = await approved(updateProfile, {
    account,
    changes: [NEW_PHONE],
  });
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const put = sent.find((request) => request.method === "PUT");
  assert.deepEqual(put?.body, { ...profile, phone: "+00 11 111 11 11" });
  assert.equal(put?.path, "/MemberPerson");
  assert.equal(put?.approved, true);
});

test("a yes or no, a number and an emptied field are changed too, once the call says whose profile it is", async () => {
  const settings = { ...profile, newsletter: true, size: 42 };
  const { approved, sent } = standIn((request) =>
    request.method === "PUT" ? ok({ data: request.body }) : ok(settings)
  );
  const changes = [
    { field: "newsletter", now: true, to: false },
    { field: "size", now: 42, to: 43 },
    { field: "phone", now: profile.phone, to: "" },
  ];
  const kept = { field: "email", text: profile.email };
  const result = await approved(updateProfile, { account, changes, kept });
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const put = sent.find((request) => request.method === "PUT");
  assert.deepEqual(put?.body, {
    ...settings,
    newsletter: false,
    phone: "",
    size: 43,
  });
  assert.equal(put?.approved, true);
  // Another person's profile, or one whose email changed since, is left alone.
  const other = await approved(updateProfile, {
    account,
    changes,
    kept: { field: "email", text: "other@example.com" },
  });
  assert.ok(
    other._tag === "Failure" && other.failure instanceof ProfileChanged
  );
  assert.deepEqual(other.failure.fields, ["email"]);
  assert.equal(sent.filter((request) => request.method === "PUT").length, 1);
});

test("a profile field that holds something else than the person read is not changed", async () => {
  const { approved, sent } = standIn(() => ok(profile));
  const result = await approved(updateProfile, {
    account,
    changes: [NEW_PHONE, { field: "city", now: "Elsewhere", to: "Newtown" }],
  });
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ProfileChanged
  );
  assert.deepEqual(result.failure.fields, ["city"]);
  assert.ok(sent.every((request) => request.method === "GET"));
});

test("a change refuses an unknown field without repeating its name", async () => {
  const { run, sent } = standIn(() => ok(profile));
  const loose = defineFunction({ ...leaveWaitlist, input: Schema.Unknown });
  const result = await run(
    call(loose, { account, ...ENTRY, reason: "moved" }, fromAgent)
  );
  assert.ok(result._tag === "Failure");
  assert.match(result.failure.message, /takes no field …/u);
  assert.deepEqual(sent, []);
});

test("a change the approval could not hold is refused, and nothing is sent", async () => {
  const { run, sent } = standIn(() => ok(profile));
  const refused = await Promise.all(
    [
      [],
      [NEW_PHONE, NEW_PHONE],
      [
        { field: "address", now: {}, to: "x" },
        { field: "address.city", now: "a", to: "b" },
      ],
      [{ field: "newsletter", now: true, to: false }],
      [{ ...NEW_PHONE, to: "0".repeat(300) }],
    ].map(
      async (changes) =>
        await run(call(updateProfile, { account, changes }, fromAgent))
    )
  );
  // A text that changes says nothing of whose profile it is.
  refused.push(
    await run(
      call(
        updateProfile,
        {
          account,
          changes: [NEW_PHONE],
          kept: { field: "phone", text: profile.phone },
        },
        fromAgent
      )
    )
  );
  for (const result of refused) {
    assert.ok(result._tag === "Failure");
    assert.notEqual(result.failure._tag, "NeedsPersonApproval");
  }
  assert.deepEqual(sent, []);
});

test("without the person's approval no change to the account is sent", async () => {
  const { run, sent } = standIn(() => ok(profile));
  const held = [
    await run(
      call(updateProfile, { account, changes: [NEW_PHONE] }, fromAgent)
    ),
    await run(call(leaveWaitlist, { account, ...ENTRY }, fromAgent)),
  ];
  for (const result of held) {
    assert.ok(result._tag === "Failure");
    assert.equal(result.failure._tag, "NeedsPersonApproval");
  }
  assert.deepEqual(sent, []);
});

test("a profile change naming a field the profile does not have changes nothing", async () => {
  const { approved, sent } = standIn(() => ok(profile));
  const result = await approved(updateProfile, {
    account,
    changes: [{ field: "nickname", now: null, to: "A" }],
  });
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
  const { approved, run, sent } = standIn((request) =>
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
  const left = await approved(leaveWaitlist, { account, ...ENTRY });
  assert.ok(left._tag === "Success" && left.success.left);
  const put = sent.find((request) => request.method === "PUT");
  assert.equal(put?.path, "/Registrations/a1b2c3/Deleted");
  assert.equal(put?.body, null);
  assert.equal(put?.approved, true);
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

test("a confirmation ASVZ answers oddly may have been asked for, and the failure says so", async () => {
  const odd = standIn((request) =>
    request.method === "GET" ? ok(profile) : ok({ responseType: "taken" })
  );
  const result = await odd.run(
    call(requestInsuranceConfirmation, { membership_id: "m-1" })
  );
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure instanceof AsvzUnavailable, String(result.failure));
  assert.match(
    result.failure.message,
    /cannot read on asking for the confirmation; it may have happened: .*before asking again/u
  );
  assert.doesNotMatch(result.failure.message, /taken"/u);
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
  const { approved, sent } = standIn(() => ok(waiting));
  for (const wrong of [
    { registration_id: "course-reg-123" },
    { title: "Sailing Course" },
    { starts: null },
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one stand-in, one approval at a time.
    const result = await approved(leaveWaitlist, {
      account,
      ...ENTRY,
      ...wrong,
    });
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotOnWaitlist
    );
  }
  assert.ok(!sent.some((request) => request.method === "PUT"));
});

test.each([
  { body: "bad gateway", status: 502 },
  { body: null, status: 302 },
  { body: { message: "moved" }, status: 307 },
])(
  "a $status on a write is not ASVZ saying no: it may have happened, and the answer says where to look",
  async (gateway) => {
    const profileChange = standIn((request) =>
      request.method === "PUT" ? gateway : ok(profile)
    );
    const changed = await profileChange.approved(updateProfile, {
      account,
      changes: [NEW_PHONE],
    });
    assert.ok(
      changed._tag === "Failure" && changed.failure instanceof AsvzUnavailable
    );
    assert.match(
      changed.failure.reason,
      /may have happened: asvz::profile::get/u
    );
    const leaving = standIn((request) =>
      request.method === "PUT" ? gateway : ok(waiting)
    );
    const left = await leaving.approved(leaveWaitlist, { account, ...ENTRY });
    assert.ok(
      left._tag === "Failure" && left.failure instanceof AsvzUnavailable
    );
    assert.match(
      left.failure.reason,
      /may have happened: asvz::registrations::waitlist/u
    );
    const asking = standIn((request) =>
      request.method === "GET" ? ok(profile) : gateway
    );
    const asked = await asking.run(
      call(requestInsuranceConfirmation, { membership_id: "m-1" })
    );
    assert.ok(
      asked._tag === "Failure" && asked.failure instanceof AsvzUnavailable
    );
    assert.match(
      asked.failure.reason,
      /look whether it came before asking again/u
    );
  }
);

test("a profile change answers with what ASVZ keeps afterwards, and merges nested fields one by one", async () => {
  const withAddress = { ...profile, address: { street: "A 1", zip: "0000" } };
  let kept: unknown = withAddress;
  const { approved, sent } = standIn((request) => {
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
  const result = await approved(updateProfile, {
    account,
    changes: [{ field: "address.street", now: "A 1", to: "B 2" }],
  });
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
  const nested = await approved(updateProfile, {
    account,
    changes: [{ field: "address.floor", now: null, to: "3" }],
  });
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
    stand.sent.map((sent) => [sent.method, sent.path, sent.account]),
    [["GET", "/MemberPerson", "personal"]]
  );
});
