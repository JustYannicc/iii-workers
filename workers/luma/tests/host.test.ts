// The host's functions Luma's MCP server lacks: what each asks connect to send to Luma's API once
// the person approved it, what it refuses, and the line they read.
import assert from "node:assert/strict";

import { refusedWith, wentTo } from "connect/testing";
import type { Sent } from "connect/testing";
import { Effect } from "effect";
import { call } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { unmarkedAddresses, unshownFields } from "person-approval/testing";
import { afterAll, beforeAll, test } from "vitest";

import {
  addGuests,
  cancelEvent,
  describeAddGuests,
  describeCancelEvent,
  EventChanged,
  NeedsPersonApproval,
  previewCancel,
  ServiceRefused,
} from "../src/contracts.ts";
import { event, fromSession, gate, luma, ok, SESSION } from "./fixtures.ts";

const START = "2027-01-20T18:00:00.000Z";
const EVENT = {
  ...event,
  id: "evt-Meetup1",
  name: "Summer meetup",
  start_at: START,
};
const theEvent = {
  event_id: EVENT.id,
  event_name: "Summer meetup",
  start_at: START,
};
const cancelling = { ...theEvent, guest_count: 12, paid: true, refund: true };
const adding = {
  ...theEvent,
  guests: [
    { email: "ada@example.com", name: "Ada" },
    { email: "bob@example.com" },
  ],
  ticket_type: { id: "ttype-Free", name: "Free" },
};

// A call that can name many people runs only when the person was shown all of it, which a worker
// takes from a gate's signed answer alone: this one has the deployment's receipt key.
let letGo = () => {};
beforeAll(() => {
  letGo = gate.holdKey();
});
afterAll(() => {
  letGo();
});

/** Luma with the event, twelve guests who paid, and one ticket type. */
const answer = (sent: Sent) => {
  switch (sent.path) {
    case "/v1/events/get": {
      return ok(EVENT);
    }
    case "/v1/events/cancel/request": {
      return ok({
        cancellation_token: "tok-123",
        guest_count: 12,
        is_paid: true,
      });
    }
    case "/v1/events/ticket-types/list": {
      return ok({ entries: [{ id: "ttype-Free", name: "Free" }] });
    }
    case "/v1/events/guests/add": {
      return ok({ skipped: [{ email: "bob@example.com" }] });
    }
    default: {
      return ok({});
    }
  }
};

/** A call an agent makes, approved by the person or not. */
const asked = async <I, O, E>(
  spec: FunctionSpec<I, O, E>,
  input: I,
  {
    allowed = true,
    luma: answers = answer,
  }: {
    readonly allowed?: boolean;
    readonly luma?: Parameters<typeof luma>[0];
  } = {}
) => {
  const { run, sent } = luma(answers, { byAgent: true });
  if (allowed) {
    gate.allowShownWhole(spec, input, SESSION);
  }
  return { result: await run(call(spec, input, fromSession)), sent };
};

test("the preview says what cancelling would do, and cancels nothing", async () => {
  const { run, sent } = luma(answer);
  const result = await run(call(previewCancel, { event_id: EVENT.id }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    ...theEvent,
    guest_count: 12,
    paid: true,
  });
  assert.deepEqual(sent.map(wentTo), [
    "GET /v1/events/get?event_id=evt-Meetup1",
    "POST /v1/events/cancel/request",
  ]);
});

test("the preview says nothing of a change when connect does not answer", async () => {
  const { run } = luma(answer, { silentAt: "/v1/events/cancel/request" });
  const result = await run(call(previewCancel, { event_id: EVENT.id }));
  assert.ok(result._tag === "Failure");
  assert.match(String(result.failure), /connect did not answer$/u);
});

test("an approved cancellation asks Luma for a token, cancels with it, and never returns it", async () => {
  const { result, sent } = await asked(cancelEvent, cancelling);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, {
    canceled: true,
    guest_count: 12,
    was_paid: true,
  });
  assert.deepEqual(
    sent.slice(1).map((s) => [s.path, s.body]),
    [
      ["/v1/events/cancel/request", { event_id: "evt-Meetup1" }],
      [
        "/v1/events/cancel",
        {
          cancellation_token: "tok-123",
          event_id: "evt-Meetup1",
          should_refund: true,
        },
      ],
    ]
  );
});

test("without the person's approval nothing is asked of Luma", async () => {
  for (const { result, sent } of await Promise.all([
    asked(cancelEvent, cancelling, { allowed: false }),
    asked(addGuests, adding, { allowed: false }),
  ])) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NeedsPersonApproval
    );
    assert.deepEqual(sent, []);
  }
});

test("an event that is not as approved is neither cancelled nor added to", async () => {
  const changed = [
    ["event_name", asked(cancelEvent, { ...cancelling, event_name: "Other" })],
    [
      "start_at",
      asked(addGuests, { ...adding, start_at: "2027-01-21T18:00:00Z" }),
    ],
    ["guest_count", asked(cancelEvent, { ...cancelling, guest_count: 11 })],
    ["paid", asked(cancelEvent, { ...theEvent, guest_count: 12, paid: false })],
    [
      "ticket_type",
      asked(addGuests, {
        ...adding,
        ticket_type: { id: "ttype-Free", name: "VIP" },
      }),
    ],
  ] as const;
  await Promise.all(
    changed.map(async ([field, made]) => {
      const { result, sent } = await made;
      assert.ok(
        result._tag === "Failure" && result.failure instanceof EventChanged,
        field
      );
      assert.deepEqual(result.failure.fields, [field]);
      assert.ok(
        sent.every(
          ({ path }) =>
            path !== "/v1/events/cancel" && path !== "/v1/events/guests/add"
        ),
        field
      );
    })
  );
});

test("a refusal reaches the caller with its status, and nothing is cancelled", async () => {
  const { result, sent } = await asked(cancelEvent, cancelling, {
    luma: { body: { message: "Event not found" }, status: 404 },
  });
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  assert.deepEqual(refusedWith(result.failure), { code: "other", status: 404 });
  assert.ok(!result.failure.message.includes("Event not found"));
  assert.equal(sent.length, 1);
});

test("a call the person could not judge is refused, and nothing is sent", async () => {
  const refused = await Promise.all([
    asked(
      cancelEvent,
      { ...cancelling, event_id: "../v1/webhooks/list" },
      { allowed: false }
    ),
    // Guests paid, and nothing says whether they are refunded; or nobody paid, and it does.
    asked(
      cancelEvent,
      { ...theEvent, guest_count: 12, paid: true },
      { allowed: false }
    ),
    asked(cancelEvent, { ...cancelling, paid: false }, { allowed: false }),
    asked(
      addGuests,
      { ...adding, ticket_type: { id: "ttype-Free", name: "a".repeat(250) } },
      { allowed: false }
    ),
  ]);
  for (const { result, sent } of refused) {
    assert.ok(
      result._tag === "Failure" &&
        !(result.failure instanceof NeedsPersonApproval)
    );
    assert.deepEqual(sent, []);
  }
});

test("adding guests names the ticket type and says who Luma skipped", async () => {
  const { result, sent } = await asked(addGuests, adding);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.skipped, ["bob@example.com"]);
  assert.deepEqual(sent.at(-1)?.body, {
    event_id: "evt-Meetup1",
    guests: adding.guests,
    ticket: { event_ticket_type_id: "ttype-Free" },
  });
});

/** The line a person reads for a call. */
const lineOf = async <I>(
  describe: FunctionSpec<
    { readonly arguments: I },
    { readonly summary: string },
    never
  >,
  input: I
) => {
  const { run } = luma(answer);
  const result = await run(
    call(describe, { arguments: input }).pipe(Effect.orDie)
  );
  assert.ok(result._tag === "Success");
  assert.ok(result.success.summary.length <= 256);
  return result.success.summary;
};

const SAME_EVENT = "the event's name and start, which have to be that event's";

interface Shown<I> {
  readonly crowd: Partial<I>;
  readonly held: Readonly<Record<string, string>>;
  readonly plain: I;
  readonly samples: readonly Partial<I>[];
}

/** Every field is in the line, each change of one on its own changes it, and `crowd` hides none. */
const showsEachField = async <I extends object, O, E>(
  contract: FunctionSpec<I, O, E>,
  describe: Parameters<typeof lineOf<I>>[0],
  { crowd, held, plain, samples }: Shown<I>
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

test("the line of a cancellation says whom it reaches and what happens to their money", async () => {
  assert.equal(
    await lineOf(describeCancelEvent, { account: "work", ...cancelling }),
    'Cancel the Luma event "Summer meetup" of 2027-01-20 18:00 UTC for good: it is deleted, and guests (12 going) are told, after its end only if refunded. Everybody who paid by card is refunded, crypto is not. As account "work" (evt-Meetup1)'
  );
  const { refund: _refund, ...free } = cancelling;
  assert.match(
    await lineOf(describeCancelEvent, { ...free, paid: false }),
    /guests \(12 going\) are told, but not after its end\. Nobody paid for it\./u
  );
  await showsEachField(cancelEvent, describeCancelEvent, {
    crowd: { event_name: "Meetup ".repeat(60) },
    held: {
      event_id: SAME_EVENT,
      paid: "refund has to go with it, and the line says what happens to the money",
    },
    plain: { account: "work", ...cancelling },
    samples: [
      { account: "home" },
      { event_name: "Winter meetup" },
      { start_at: "2027-01-21T18:00:00Z" },
      { guest_count: 13 },
      { refund: false },
    ],
  });
});

test("the line of adding guests has every address, whole, and each field", async () => {
  const input = { account: "work", ...adding };
  assert.equal(
    await lineOf(describeAddGuests, input),
    'Put "ada@example.com" as "Ada", "bob@example.com" on the list of the Luma event "Summer meetup" of 2027-01-20 18:00 UTC, as going, ticket "Free". Luma tells them. As account "work" (evt-Meetup1)'
  );
  await showsEachField(addGuests, describeAddGuests, {
    crowd: { event_name: "Meetup ".repeat(60) },
    held: {
      event_id: SAME_EVENT,
      "ticket_type.id": "the ticket type's name, which has to be that type's",
    },
    plain: input,
    samples: [
      { account: "home" },
      { event_name: "Winter meetup" },
      { start_at: "2027-01-21T18:00:00Z" },
      { guests: [{ email: "ada@example.com", name: "Ada" }] },
      { guests: [{ email: "ada@example.com" }, { email: "bob@example.com" }] },
      { notify: false },
      { status: "waitlist" },
      { status: "pending_approval" },
      { ticket_type: { id: "ttype-Free", name: "VIP" } },
    ],
  });
  const long = await lineOf(describeAddGuests, {
    ...input,
    event_name: "Meetup ".repeat(60),
  });
  assert.ok(long.includes('"bob@example.com"') && long.includes("…"));
});

test("the line of a call that will be refused says so", async () => {
  const { refund: _refund, ...unsaid } = cancelling;
  assert.equal(
    await lineOf(describeCancelEvent, unsaid),
    "This will be refused: guests paid: say refund true or false"
  );
  assert.equal(
    await lineOf(describeAddGuests, {
      ...adding,
      ticket_type: { id: "ttype-Free", name: "a".repeat(250) },
    }),
    "This will be refused: the names of the event or the ticket are too long for one line: let them add the guests on Luma themselves"
  );
});

const people = (length: number) =>
  Array.from({ length }, (_, n) => ({ email: `guest-${n}@example.com` }));

test("more guests than fit are counted, and run only when the person was shown them all", async () => {
  const many = { ...adding, guests: people(20) };
  assert.match(
    await lineOf(describeAddGuests, many),
    /^20 guests\. Put them on the list of the Luma event "Summer meetup" of 2027-01-20 18:00 UTC, as going, ticket "Free"\. Luma tells them\. More: open the whole call\. Some of it: guests "guest-0@example\.com"/u
  );
  const { run, sent } = luma(answer, { byAgent: true });
  gate.allow(addGuests, many, "s_excerpt");
  const excerpt = await run(
    call(addGuests, many, { metadata: { __harness_session: "s_excerpt" } })
  );
  assert.ok(
    excerpt._tag === "Failure" &&
      excerpt.failure instanceof NeedsPersonApproval &&
      excerpt.failure.reason === "not_shown_in_full"
  );
  assert.deepEqual(sent, []);
  const whole = await asked(addGuests, many);
  assert.equal(whole.result._tag, "Success");
});

test("a letter of another alphabet in a guest's address is said, among many too", async () => {
  assert.deepEqual(
    await unmarkedAddresses({
      calls: [
        { ...adding, guests: people(1) },
        { ...adding, guests: people(20) },
      ],
      contract: addGuests,
      lineOf: async (input) => await lineOf(describeAddGuests, input),
    }),
    []
  );
});
