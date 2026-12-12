// The guest's side on luma.com's pages: what each function asks web-sessions to run, and that an
// action acts only after the person allowed exactly what luma::prepare showed, once.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect } from "effect";
import { call } from "iii-effect";
import { NeedsPerson, NotAsAgreed } from "web-sessions/contracts";

import {
  accountSettings,
  buy,
  myTicket,
  NeedsPersonApproval,
  NotPossible,
  prepare,
  OutcomeUnknown,
  QuoteRefused,
  register,
  registrationForm,
  UnexpectedPage,
} from "../src/contracts.ts";
import {
  DIGEST,
  fromAgent,
  onPages,
  SESSION,
  stoppedAt,
} from "./pages-fixture.ts";
import type { Answer, RunInput } from "./pages-fixture.ts";

const free = {
  button: "Register",
  event: "Winter meetup",
  price: "Free",
  ticket: "General",
};
const paid = {
  button: "Get Ticket",
  event: "Winter meetup",
  price: "CHF 39",
  ticket: "Regular",
};
const done = { account: "personal", results: { after: { text: "You're In" } } };

/** prepare's answer as the action's input: the quote, the words and the total, unchanged. */
const approvalOf = (prepared: {
  quote: string;
  shows: Record<string, string>;
  total: number;
}) => ({
  account: "personal",
  quote: prepared.quote,
  shows: prepared.shows,
  total: prepared.total,
});

await test("a registration form is read as a visitor when no sign-in is named", async () => {
  const { run, runs } = onPages(() => ({
    account: "",
    results: {
      cta: { label: "Join Waitlist" },
      event: { name: "Winter meetup" },
      open: [{ name: "Regular" }],
      tickets: [
        { name: "Regular", price: "CHF 39" },
        { name: "Early Bird", price: null },
      ],
    },
  }));
  const result = await run(call(registrationForm, { event_id: "evt-Meetup1" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    action: "Join Waitlist",
    event: "Winter meetup",
    ticket_types: [
      { available: true, name: "Regular", price: "CHF 39" },
      { available: false, name: "Early Bird", price: null },
    ],
  });
  assert.equal(runs[0]?.guest, true);
  assert.equal(runs[0]?.intent, "read");
  assert.deepEqual(runs[0]?.steps[0], { do: "go", path: "/event/evt-Meetup1" });
});

await test("a page without the title or the button is UnexpectedPage", async () => {
  const { run } = onPages(() => ({ account: "", results: {} }));
  const result = await run(call(registrationForm, { event_id: "evt-Meetup1" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof UnexpectedPage
  );
});

await test("prepare stops at what the person approves and keeps a quote", async () => {
  const { run, runs } = onPages(() => stoppedAt(free));
  const result = await run(
    call(prepare, {
      account: "personal",
      action: "register",
      answers: [{ label: "Company", value: "Example AG" }],
      event_id: "evt-Meetup1",
      ticket: "General",
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.shows, {
    ...free,
    answers: "Company: Example AG",
    event_id: "evt-Meetup1",
  });
  assert.equal(result.success.total, 0);
  const [first] = runs;
  const intent = first?.intent;
  assert.ok(
    intent !== undefined && intent !== "read" && intent.approved === undefined
  );
  // The preview comes before the first step that acts.
  const acting =
    first?.steps.findIndex((s) =>
      ["click", "fill", "press", "choose"].includes(s.do)
    ) ?? -1;
  const preview = first?.steps.findIndex((s) => s.do === "preview") ?? -1;
  assert.ok(preview >= 0 && preview < acting);
});

await test("a paid ticket is bought, never registered as free; its total counts the tickets", async () => {
  const { run } = onPages(() => stoppedAt(paid));
  const asFree = await run(
    call(prepare, {
      action: "register",
      event_id: "evt-Meetup1",
      ticket: "Regular",
    })
  );
  assert.ok(
    asFree._tag === "Failure" && asFree.failure instanceof UnexpectedPage
  );
  const bought = await run(
    call(prepare, {
      action: "buy",
      event_id: "evt-Meetup1",
      quantity: 2,
      ticket: "Regular",
    })
  );
  assert.ok(bought._tag === "Success");
  assert.equal(bought.success.total, 7800);
});

await test("a person's allow of exactly the prepared words acts, with the same steps, once", async () => {
  const { approved, run, runs } = onPages((_input: RunInput, n: number) =>
    n === 1 ? stoppedAt(free) : done
  );
  const result = await run(
    Effect.gen(function* flow() {
      const prepared = yield* call(prepare, {
        account: "personal",
        action: "register",
        event_id: "evt-Meetup1",
        ticket: "General",
      });
      const input = approvalOf(prepared);
      const first = yield* approved(register, input);
      const again = yield* Effect.result(approved(register, input));
      return { again, first };
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.first, {
    done: true,
    page_says: "You're In",
  });
  const { again } = result.success;
  assert.ok(again._tag === "Failure" && again.failure instanceof QuoteRefused);
  assert.equal(runs.length, 2);
  assert.deepEqual(runs[1]?.steps, runs[0]?.steps);
  const second = runs[1]?.intent;
  assert.ok(second !== undefined && second !== "read");
  assert.deepEqual(second.approved, { approve: DIGEST });
});

/** The gate held the call, let a grant through, or let full mode through: no receipt. */
const withoutAllow = async (mode: "hold" | "grant" | "full") => {
  const { gate, run, runs } = onPages(() => stoppedAt(free));
  const result = await run(
    Effect.gen(function* flow() {
      const prepared = yield* call(prepare, {
        action: "register",
        event_id: "evt-Meetup1",
        ticket: "General",
      });
      const { account: _none, ...args } = approvalOf(prepared);
      gate.decide(mode, SESSION, register.id, args);
      return yield* call(register, args, fromAgent);
    })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NeedsPersonApproval
  );
  assert.equal(result.failure.reason, "not_allowed");
  assert.equal(runs.length, 1);
};

await test("a call the gate only holds acts on nothing", async () => {
  await withoutAllow("hold");
});
await test("an always-allow grant acts on nothing", async () => {
  await withoutAllow("grant");
});
await test("mode full acts on nothing", async () => {
  await withoutAllow("full");
});

await test("words other than the prepared ones are refused, even with an allow, and nothing acts", async () => {
  const { approved, run, runs } = onPages(() => stoppedAt(paid));
  const result = await run(
    Effect.gen(function* flow() {
      const prepared = yield* call(prepare, {
        account: "personal",
        action: "buy",
        event_id: "evt-Meetup1",
        ticket: "Regular",
      });
      const cheaper = {
        ...approvalOf(prepared),
        shows: { ...prepared.shows, price: "CHF 9" },
      };
      return yield* approved(buy, cheaper);
    })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof QuoteRefused
  );
  assert.equal(runs.length, 1);
});

await test("a page that no longer shows what was approved, or a payment that waits, comes back as it is", async () => {
  const changed = new NotAsAgreed({
    expected: "CHF 39",
    found: "CHF 49",
    site: "luma",
    step: 2,
  });
  const waiting = new NeedsPerson({
    account: "personal",
    fix: "Confirm the payment in your bank's app.",
    site: "luma",
    why: "payment_confirmation",
  });
  const outcomes = await Promise.all(
    [changed, waiting].map(async (failure) => {
      const { approved, run } = onPages((_input: RunInput, n: number) =>
        n === 1 ? stoppedAt(paid) : failure
      );
      const result = await run(
        Effect.gen(function* flow() {
          const prepared = yield* call(prepare, {
            account: "personal",
            action: "buy",
            event_id: "evt-Meetup1",
            ticket: "Regular",
          });
          return yield* approved(buy, approvalOf(prepared));
        })
      );
      return { failure, result };
    })
  );
  for (const { failure, result } of outcomes) {
    assert.ok(result._tag === "Failure");
    assert.equal(result.failure._tag, failure._tag);
  }
});

await test("the person's ticket comes back as the page states it, never its QR code", async () => {
  const { run } = onPages(() => ({
    account: "personal",
    results: { standing: { text: "You're In" } },
  }));
  const result = await run(
    call(myTicket, { account: "personal", event_id: "evt-Meetup1" })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    event_id: "evt-Meetup1",
    shown_at: "https://luma.com/event/evt-Meetup1",
    status: "You're In",
  });
});

await test("changing the account itself is NotPossible, and nothing runs", async () => {
  const { run, runs } = onPages(() => stoppedAt(free));
  const result = await run(call(accountSettings, { what: "delete" }));
  assert.ok(result._tag === "Failure" && result.failure instanceof NotPossible);
  assert.equal(runs.length, 0);
});

await test("register needs a ticket whose price reads as free, and asks nothing of the page otherwise", async () => {
  const { run, runs } = onPages(() =>
    stoppedAt({ ...free, price: "Pay what you want" })
  );
  const noTicket = await run(
    call(prepare, { action: "register", event_id: "evt-Meetup1" })
  );
  assert.equal(noTicket._tag, "Failure");
  assert.equal(runs.length, 0);
  const unclear = await run(
    call(prepare, {
      action: "register",
      event_id: "evt-Meetup1",
      ticket: "General",
    })
  );
  assert.ok(
    unclear._tag === "Failure" && unclear.failure instanceof UnexpectedPage
  );
});

await test("buying checks checkout's total before the click that pays", async () => {
  const { approved, run, runs } = onPages((_input, n) =>
    n === 1 ? stoppedAt(paid) : done
  );
  const result = await run(
    Effect.gen(function* flow() {
      const prepared = yield* call(prepare, {
        account: "personal",
        action: "buy",
        event_id: "evt-Meetup1",
        quantity: 2,
        ticket: "Regular",
      });
      assert.equal(prepared.shows.total, "CHF 78");
      return yield* approved(buy, approvalOf(prepared));
    })
  );
  assert.ok(result._tag === "Success");
  const steps = runs[1]?.steps ?? [];
  const expectAt = steps.findIndex((s) => s.do === "expect");
  const submitAt = steps.findLastIndex((s) => s.do === "click");
  assert.ok(expectAt > 0 && expectAt < submitAt);
  assert.deepEqual(steps[expectAt], {
    css: ".lux-modal, [role='dialog']",
    do: "expect",
    text: "CHF 78",
  });
});

await test("a page that still shows the button after submitting is not done", async () => {
  const stillThere = {
    account: "personal",
    results: { after: { text: "Register" } },
  };
  const { approved, run } = onPages((_input, n) =>
    n === 1 ? stoppedAt(free) : stillThere
  );
  const result = await run(
    Effect.gen(function* flow() {
      const prepared = yield* call(prepare, {
        account: "personal",
        action: "register",
        event_id: "evt-Meetup1",
        ticket: "General",
      });
      return yield* approved(register, approvalOf(prepared));
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { done: false, page_says: "Register" });
});

/** The first run stops at the preview; the second's answer never comes back. */
const lost: Answer = (_input, n) => (n === 1 ? stoppedAt(paid) : "lost");

await test("an action whose answer is lost may have happened: OutcomeUnknown, never unavailable", async () => {
  const { approved, run } = onPages(lost);
  const result = await run(
    Effect.gen(function* flow() {
      const prepared = yield* call(prepare, {
        account: "personal",
        action: "buy",
        event_id: "evt-Meetup1",
        ticket: "Regular",
      });
      return yield* approved(buy, approvalOf(prepared));
    })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof OutcomeUnknown
  );
});

await test("follow on a calendar already followed is refused at prepare; the button is clicked by its place", async () => {
  const following = onPages(() =>
    stoppedAt({ button: "Following", calendar: "Book club" })
  );
  const refused = await following.run(
    call(prepare, { action: "follow", calendar_id: "cal-Club1" })
  );
  assert.ok(
    refused._tag === "Failure" && refused.failure instanceof UnexpectedPage
  );
  const fresh = onPages(() =>
    stoppedAt({ button: "Follow", calendar: "Book club" })
  );
  const prepared = await fresh.run(
    call(prepare, { action: "follow", calendar_id: "cal-Club1" })
  );
  assert.ok(prepared._tag === "Success");
  assert.equal(prepared.success.shows.calendar_id, "cal-Club1");
  const click = fresh.runs[0]?.steps.find((s) => s.do === "click");
  assert.deepEqual(click, {
    do: "click",
    target: { css: "button.lux-button" },
  });
});

await test("check-in names its guest by email, which the page finds exactly", async () => {
  const { run, runs } = onPages(() => stoppedAt({ event: "Winter meetup" }));
  const byName = await run(
    call(prepare, { action: "check-in", event_id: "evt-Meetup1", guest: "Ann" })
  );
  assert.equal(byName._tag, "Failure");
  assert.equal(runs.length, 0);
});

await test("a quote prepared for one sign-in, or with another total, is refused even with an allow", async () => {
  const { approved, run, runs } = onPages(() => stoppedAt(paid));
  const result = await run(
    Effect.gen(function* flow() {
      const prepared = yield* call(prepare, {
        account: "personal",
        action: "buy",
        event_id: "evt-Meetup1",
        ticket: "Regular",
      });
      const otherAccount = yield* Effect.result(
        approved(buy, { ...approvalOf(prepared), account: "work" })
      );
      const otherTotal = yield* Effect.result(
        approved(buy, { ...approvalOf(prepared), total: 100 })
      );
      return { otherAccount, otherTotal };
    })
  );
  assert.ok(result._tag === "Success");
  for (const refused of [
    result.success.otherAccount,
    result.success.otherTotal,
  ]) {
    assert.ok(
      refused._tag === "Failure" && refused.failure instanceof QuoteRefused
    );
  }
  assert.equal(runs.length, 1);
});
