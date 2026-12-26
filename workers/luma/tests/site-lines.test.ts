// What a person reads before an action on luma.com: every word the page showed them and everything
// the call sends besides, in one line of at most 256 characters, whatever a host writes there.
import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { call, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import {
  describeBuy,
  describeCancel,
  describeCheckIn,
  describeFollow,
  describeRegister,
  describeUnfollow,
  register,
} from "../src/contracts.ts";
import {
  describeBuyLive,
  describeCancelLive,
  describeCheckInLive,
  describeFollowLive,
  describeRegisterLive,
  describeUnfollowLive,
} from "../src/describe.ts";

type Call = typeof register.input.Type;
type Describe = typeof describeRegister;

const worker = serve(
  describeBuyLive,
  describeCancelLive,
  describeCheckInLive,
  describeFollowLive,
  describeRegisterLive,
  describeUnfollowLive
).pipe(Layer.provideMerge(testLayer()));

const lineOf = async (describe: Describe, input: Call) => {
  const { summary } = await Effect.runPromise(
    call(describe, { arguments: input }).pipe(Effect.provide(worker))
  );
  assert.ok(summary.length <= 256, summary);
  return summary;
};

const WHEN = "Jan 20 Wednesday, January 20 19:00 - 21:00";
const event = { button: "Register", event: "Summer meetup", when: WHEN };
const base = { account: "personal", quote: "q-1", total: 0 };
const REGISTER: Call = {
  ...base,
  asked: { answers: "Diet: vegan", event_id: "evt-Meetup1", quantity: "2" },
  shows: {
    approve: {
      ...event,
      host: "Meetup Hosts",
      price: "Free",
      ticket: "Standard",
    },
  },
};
const BUY: Call = {
  ...base,
  asked: { event_id: "evt-Meetup1", quantity: "2" },
  shows: {
    approve: { ...event, price: "CHF 39.00", ticket: "Supporter" },
    checkout: { total: "CHF 78.00" },
  },
  total: 7800,
};
const CANCEL: Call = {
  ...base,
  asked: { event_id: "evt-Meetup1" },
  shows: {
    approve: {
      event: "Summer meetup",
      host: "Meetup Hosts",
      standing: "You're In",
      when: WHEN,
    },
  },
};
const calendar = (button: string): Call => ({
  ...base,
  asked: { calendar_id: "cal-Meetups1" },
  shows: { approve: { button, calendar: "City Meetups" } },
});
const CHECK_IN: Call = {
  ...base,
  asked: { event_id: "evt-Meetup1", guest: "ada@example.com" },
  shows: { approve: { event: "Summer meetup", guest: "ada@example.com" } },
};

const LINES: readonly (readonly [string, Describe, Call, string])[] = [
  [
    "registering",
    describeRegister,
    REGISTER,
    'Register for "Summer meetup" ("Jan 20 Wednesday, January 20 19:00 - 21:00") by "Meetup Hosts", who see it: 2 tickets "Standard" at "Free", by the button "Register", answering "Diet: vegan". As account "personal" (evt-Meetup1)',
  ],
  [
    "buying",
    describeBuy,
    BUY,
    'Pay "CHF 78.00" with the card or Link saved on Luma for 2 tickets "Supporter" ("CHF 39.00") to "Summer meetup" ("Jan 20 Wednesday, January 20 19:00 - 21:00"), by the button "Register". As account "personal" (evt-Meetup1)',
  ],
  [
    "cancelling",
    describeCancel,
    CANCEL,
    `Cancel the registration for "Summer meetup" ("Jan 20 Wednesday, January 20 19:00 - 21:00") by "Meetup Hosts", who see it. It says "You're In" now. Luma refunds nothing by itself. As account "personal" (evt-Meetup1)`,
  ],
  [
    "following",
    describeFollow,
    calendar("Follow"),
    'Follow the Luma calendar "City Meetups", which then emails its new events and may tell its admins. Its button says "Follow" now. As account "personal" (cal-Meetups1)',
  ],
  [
    "unfollowing",
    describeUnfollow,
    calendar("Following"),
    'Unfollow the Luma calendar "City Meetups". Its button says "Following" now. As account "personal" (cal-Meetups1)',
  ],
  [
    "checking a guest in",
    describeCheckIn,
    CHECK_IN,
    'Check "ada@example.com" in at "Summer meetup", found as "ada@example.com". As account "personal" (evt-Meetup1)',
  ],
];

/** The call with one of its words changed, for each word the page showed or the call asked for. */
const eachChanged = (input: Call) => [
  ...Object.entries(input.shows).flatMap(([preview, fields]) =>
    Object.keys(fields).flatMap((field) =>
      ["Else", null].map((words) => ({
        input: {
          ...input,
          shows: { ...input.shows, [preview]: { ...fields, [field]: words } },
        },
        what: `${field}: ${words ?? "nothing"}`,
      }))
    )
  ),
  ...Object.keys(input.asked)
    // An id stands behind the names it goes with, where there is room; the quote holds both.
    .filter((name) => !name.endsWith("_id"))
    .map((name) => ({
      input: { ...input, asked: { ...input.asked, [name]: "3" } },
      what: name,
    })),
  { input: { ...input, account: "work" }, what: "account" },
  {
    input: { ...input, asked: { ...input.asked, extra: "more" } },
    what: "something nobody expects",
  },
];

for (const [what, describe, input, expected] of LINES) {
  test(`the line of ${what} says every word the page showed and the call asks`, async () => {
    assert.equal(await lineOf(describe, input), expected);
    const changed = await Promise.all(
      eachChanged(input).map(async ({ input: other, what: field }) => ({
        field,
        said: await lineOf(describe, other),
      }))
    );
    for (const { field, said } of changed) {
      assert.notEqual(said, expected, field);
      assert.doesNotMatch(said, /^This will be refused/u, field);
    }
    assert.equal(
      new Set(changed.map(({ said }) => said)).size,
      changed.length,
      "no two changes read alike"
    );
  });
}

test("two dates of one event read apart, and a page without a date says nothing of it", async () => {
  const approve = { ...CANCEL.shows.approve };
  const lines = await Promise.all(
    [WHEN, "Jan 27 Wednesday, January 27 19:00 - 21:00", null].map(
      async (when) =>
        await lineOf(describeCancel, {
          ...CANCEL,
          shows: { approve: { ...approve, when } },
        })
    )
  );
  assert.equal(new Set(lines).size, 3);
  assert.match(lines[2] ?? "", /for "Summer meetup" by "Meetup Hosts"/u);
  assert.doesNotMatch(lines[2] ?? "", /when|nothing\)/u);
});

test("long names are cut where it can be seen, and never push out what it costs or who it is", async () => {
  const long = "Meetup ".repeat(60);
  const buying = await lineOf(describeBuy, {
    ...BUY,
    asked: { ...BUY.asked, answers: long },
    shows: {
      approve: { ...BUY.shows.approve, event: long, ticket: long },
      checkout: { total: "CHF 78.00" },
    },
  });
  assert.match(
    buying,
    /^Pay "CHF 78\.00" with .* 2 tickets "Meet.*…" \("CHF 39\.00"\) to "Meet.*…" \("Jan 20 Wednesday, January 20 19:00 - 21:00"\), .*, answering "Meet.*…" \(420 characters\)\. As account "personal"$/u
  );
  const registering = await lineOf(describeRegister, {
    ...REGISTER,
    shows: { approve: { ...REGISTER.shows.approve, event: long, host: long } },
  });
  assert.match(
    registering,
    /19:00 - 21:00"\) by "Meet.*…" \(420 characters\), who see it: 2 tickets/u
  );
  // A name cannot say another price.
  const sly = await lineOf(describeBuy, {
    ...BUY,
    shows: {
      ...BUY.shows,
      approve: { ...BUY.shows.approve, event: 'Tea". Pay "CHF 0' },
    },
  });
  assert.ok(sly.includes(String.raw`to "Tea\". Pay \"CHF 0" ("Jan 20`), sly);
});

test("an action refuses a field it does not take, by its name", () => {
  assert.throws(
    () =>
      Schema.decodeUnknownSync(register.input)({ ...REGISTER, answers: "x" }),
    /it takes no field answers/u
  );
});

test("a letter of another alphabet in a guest's address is said", async () => {
  const guest = "ada@ex\u0430mple.com";
  assert.match(
    await lineOf(describeCheckIn, {
      ...CHECK_IN,
      asked: { ...CHECK_IN.asked, guest },
      shows: { approve: { event: "Summer meetup", guest } },
    }),
    /^Check "ada@ex\u0430mple\.com" \(CYRILLIC \u0430\) in at/u
  );
});
