// The guest's side on a scripted luma.com, through web-sessions' own functions: an action acts only
// after the person allowed exactly what luma::prepare showed, once, and only while the page shows
// exactly that again right before the step that acts.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";
import { run } from "web-sessions/contracts";

import {
  accountSettings,
  buy,
  cancelRegistration,
  checkIn,
  follow,
  myTicket,
  NeedsPersonApproval,
  NotAsAgreed,
  NotPossible,
  OutcomeUnknown,
  PageChanged,
  prepare,
  QuoteRefused,
  register,
  registrationForm,
  UnexpectedPage,
} from "../src/contracts.ts";
import {
  CALENDAR,
  EVENT,
  fromAgent,
  GUEST,
  lumaSite,
  onLuma,
  SESSION,
} from "./luma-site.ts";

const account = "personal";

/** prepare's answer as the action's input: the quote and what it showed, unchanged. */
const approvalOf = (prepared: typeof prepare.output.Type) => ({
  account,
  asked: prepared.asked,
  quote: prepared.quote,
  shows: prepared.shows,
  total: prepared.total,
});

const prepareBuy = call(prepare, {
  account,
  action: "buy",
  event_id: EVENT,
  quantity: 2,
  ticket: "Regular",
});
const prepareRegister = call(prepare, {
  account,
  action: "register",
  event_id: EVENT,
  ticket: "General",
});

test("a registration form is read as a visitor when no sign-in is named", async () => {
  const site = lumaSite();
  const h = await onLuma(site.pages);
  const result = await h.run(call(registrationForm, { event_id: EVENT }));
  await h.close();
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    action: "Get Ticket",
    event: "Winter meetup",
    ticket_types: [
      { available: true, name: "General", price: "Free" },
      { available: true, name: "Regular", price: "CHF 39" },
    ],
    unreadable_ticket_types: 0,
  });
  assert.deepEqual(
    h.seen.map((r) => r.account),
    [undefined]
  );
});

test("a form counts ticket types whose names are missing or blank", async ({
  onTestFinished,
}) => {
  const h = await onLuma({
    [`/event/${EVENT}`]: `<h1>Meetup</h1>
      <fieldset class="ticket-type-btn"><div class="name">General</div></fieldset>
      <fieldset class="ticket-type-btn"><div class="fs-sm">Free</div></fieldset>
      <fieldset class="ticket-type-btn"><div class="name">  </div></fieldset>
      <div class="cta-wrapper"><div class="cta"><button>Register</button></div></div>`,
  });
  onTestFinished(h.close);
  const result = await h.run(call(registrationForm, { event_id: EVENT }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.ticket_types, [
    { available: true, name: "General", price: null },
  ]);
  assert.equal(result.success.unreadable_ticket_types, 2);
});

test("prepare stops before the step that acts, with what the page showed, and changes nothing", async () => {
  const site = lumaSite();
  site.page.flow = "one-click";
  site.page.button = "One-Click RSVP";
  const h = await onLuma(site.pages);
  const result = await h.run(prepareRegister);
  await h.close();
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.shows, {
    approve: {
      button: "One-Click RSVP",
      event: "Winter meetup",
      host: "Meetup Hosts",
      price: "Free",
      ticket: "General",
      when: "Jan 20 Wednesday, January 20 19:00 - 21:00",
    },
  });
  assert.deepEqual(result.success.asked, { event_id: EVENT });
  assert.equal(result.success.total, 0);
  // Luma's one-click RSVP registers at the event's button, so prepare never presses it.
  assert.deepEqual(site.writes, []);
});

test("an event that moved to another day since it was prepared is left alone, and one without a date is not", async () => {
  const site = lumaSite();
  site.page.flow = "one-click";
  site.page.button = "One-Click RSVP";
  const h = await onLuma(site.pages);
  const moved = await h.run(
    Effect.gen(function* moving() {
      const prepared = yield* prepareRegister;
      site.page.when = "Wednesday, January 27 19:00 - 21:00";
      return yield* Effect.flip(h.approved(register, approvalOf(prepared)));
    })
  );
  assert.ok(moved._tag === "Success", JSON.stringify(moved));
  assert.ok(moved.success instanceof NotAsAgreed);
  assert.deepEqual(site.writes, []);
  site.page.when = null;
  const undated = await h.run(
    Effect.gen(function* registering() {
      const prepared = yield* prepareRegister;
      assert.equal(prepared.shows.approve?.when, null);
      return yield* h.approved(register, approvalOf(prepared));
    })
  );
  await h.close();
  assert.ok(undated._tag === "Success", JSON.stringify(undated));
  assert.equal(undated.success.done, true);
  assert.deepEqual(site.writes, ["register"]);
});

test("a person's allow of exactly the prepared words registers once", async () => {
  const site = lumaSite();
  site.page.flow = "one-click";
  site.page.button = "One-Click RSVP";
  const h = await onLuma(site.pages);
  const result = await h.run(
    Effect.gen(function* flow() {
      const prepared = yield* prepareRegister;
      const first = yield* h.approved(register, approvalOf(prepared));
      const again = yield* Effect.result(
        h.approved(register, approvalOf(prepared))
      );
      return { again, first };
    })
  );
  await h.close();
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.first, {
    done: true,
    page_says: "You're In",
  });
  assert.ok(
    result.success.again._tag === "Failure" &&
      result.success.again.failure instanceof QuoteRefused
  );
  assert.deepEqual(site.writes, ["register"]);
});

test("a registration with a form answers the host's questions before, and registers only at its submit", async () => {
  const site = lumaSite();
  site.page.flow = "form";
  site.page.button = "Register";
  const h = await onLuma(site.pages);
  const result = await h.run(
    Effect.gen(function* flow() {
      const prepared = yield* call(prepare, {
        account,
        action: "register",
        answers: [{ label: "Company", value: "Acme" }],
        event_id: EVENT,
        ticket: "General",
      });
      const before = [...site.writes];
      site.page.open = false;
      const registered = yield* h.approved(register, approvalOf(prepared));
      return { before, prepared, registered };
    })
  );
  await h.close();
  assert.ok(result._tag === "Success");
  const { before, prepared, registered } = result.success;
  assert.equal(prepared.shows.approve?.host, "Meetup Hosts");
  assert.deepEqual(prepared.asked, {
    answers: "Company: Acme",
    event_id: EVENT,
  });
  assert.deepEqual(before, []);
  assert.deepEqual(registered, { done: true, page_says: "You're In" });
  assert.deepEqual(site.writes, ["register (Company: Acme)"]);
});

test("answers for an event that registers in one click are refused, and nothing is pressed", async () => {
  const site = lumaSite();
  site.page.flow = "one-click";
  site.page.button = "One-Click RSVP";
  const h = await onLuma(site.pages);
  const result = await h.run(
    call(prepare, {
      account,
      action: "register",
      answers: [{ label: "Company", value: "Acme" }],
      event_id: EVENT,
      ticket: "General",
    })
  );
  await h.close();
  assert.ok(
    result._tag === "Failure" && result.failure instanceof UnexpectedPage
  );
  assert.deepEqual(site.writes, []);
  assert.ok(h.seen.every((r) => r.method === "GET"));
});

/** The gate held the call, let a grant through, or let full mode through: no receipt. */
const withoutAllow = async (mode: "hold" | "grant" | "full") => {
  const site = lumaSite();
  site.page.flow = "one-click";
  site.page.button = "One-Click RSVP";
  const h = await onLuma(site.pages);
  const result = await h.run(
    Effect.gen(function* flow() {
      const prepared = yield* prepareRegister;
      const args = approvalOf(prepared);
      h.gate.decide(mode, SESSION, register.id, args);
      return yield* call(register, args, fromAgent);
    })
  );
  await h.close();
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NeedsPersonApproval
  );
  assert.equal(result.failure.reason, "not_allowed");
  assert.deepEqual(site.writes, []);
};

test("a call the gate only holds acts on nothing", async () => {
  await withoutAllow("hold");
});
test("an always-allow grant acts on nothing", async () => {
  await withoutAllow("grant");
});
test("mode full acts on nothing", async () => {
  await withoutAllow("full");
});

test("words other than the prepared ones are refused, even with an allow, and nothing acts", async () => {
  const site = lumaSite();
  const h = await onLuma(site.pages);
  const result = await h.run(
    Effect.gen(function* flow() {
      const prepared = yield* prepareBuy;
      const cheaper = {
        ...approvalOf(prepared),
        shows: { ...prepared.shows, checkout: { total: "CHF 9.00" } },
      };
      return yield* h.approved(buy, cheaper);
    })
  );
  await h.close();
  assert.ok(
    result._tag === "Failure" && result.failure instanceof QuoteRefused
  );
  assert.deepEqual(site.writes, []);
});

test("buy reads checkout's total before the click that pays, and pays it once allowed", async () => {
  const site = lumaSite();
  const h = await onLuma(site.pages);
  const result = await h.run(
    Effect.gen(function* flow() {
      const prepared = yield* prepareBuy;
      const before = [...site.writes];
      // A person closes the checkout prepare opened; the action opens it again.
      site.page.open = false;
      const bought = yield* h.approved(buy, approvalOf(prepared));
      return { before, bought, prepared };
    })
  );
  await h.close();
  assert.ok(result._tag === "Success");
  const { before, bought, prepared } = result.success;
  assert.deepEqual(prepared.shows.checkout, { total: "CHF 78.00" });
  assert.equal(prepared.total, 7800);
  assert.deepEqual(prepared.asked, { event_id: EVENT, quantity: "2" });
  assert.deepEqual(before, []);
  assert.deepEqual(bought, { done: true, page_says: "You're In" });
  assert.deepEqual(site.writes, ["pay"]);
});

test("a total that moved between prepare and the action is NotAsAgreed, and nothing is paid", async () => {
  const site = lumaSite();
  const h = await onLuma(site.pages);
  const result = await h.run(
    Effect.gen(function* flow() {
      const prepared = yield* prepareBuy;
      site.page.open = false;
      site.page.total = "CHF 80.00";
      return yield* h.approved(buy, approvalOf(prepared));
    })
  );
  await h.close();
  assert.ok(result._tag === "Failure" && result.failure instanceof NotAsAgreed);
  assert.deepEqual(site.writes, []);
});

test("a second total that reads differently is PageChanged, and nothing is paid", async () => {
  const site = lumaSite();
  const h = await onLuma(site.pages);
  const result = await h.run(
    Effect.gen(function* flow() {
      const prepared = yield* prepareBuy;
      site.page.open = false;
      site.page.secondTotal = "CHF 1.00";
      return yield* h.approved(buy, approvalOf(prepared));
    })
  );
  await h.close();
  assert.ok(result._tag === "Failure" && result.failure instanceof PageChanged);
  assert.deepEqual(site.writes, []);
});

test("buying a ticket that reads as free stops before any click", async () => {
  const site = lumaSite();
  site.page.price = "Free";
  site.page.flow = "one-click";
  site.page.button = "One-Click RSVP";
  const h = await onLuma(site.pages);
  const result = await h.run(prepareBuy);
  await h.close();
  assert.ok(
    result._tag === "Failure" && result.failure instanceof UnexpectedPage
  );
  assert.deepEqual(site.writes, []);
  assert.ok(h.seen.every((r) => r.method === "GET"));
});

test("register refuses a ticket that may cost money, and presses nothing", async () => {
  const site = lumaSite();
  site.page.flow = "one-click";
  site.page.button = "One-Click RSVP";
  const h = await onLuma(site.pages);
  const result = await h.run(
    call(prepare, {
      account,
      action: "register",
      event_id: EVENT,
      ticket: "Regular",
    })
  );
  await h.close();
  assert.ok(
    result._tag === "Failure" && result.failure instanceof UnexpectedPage
  );
  assert.deepEqual(site.writes, []);
});

test("a run that fails after the click that pays is read back, also when that read is not begun at once: done when the page says so", async () => {
  const site = lumaSite();
  let unbegun = 2;
  const h = await onLuma(
    {
      ...site.pages,
      // Paid, then sent off luma.com (a bank's confirmation page), where the run cannot follow.
      [`POST /event/${EVENT}/submit`]: () => {
        site.writes.push("pay");
        site.page.open = false;
        site.page.button = "You're In";
        return { redirect: "https://bank.example.com/confirm" };
      },
    },
    undefined,
    (functionId) => {
      if (functionId !== run.id || site.writes.length === 0 || unbegun === 0) {
        return;
      }
      unbegun -= 1;
      return "caller_unanswered";
    }
  );
  const result = await h.run(
    Effect.gen(function* flow() {
      const prepared = yield* prepareBuy;
      site.page.open = false;
      return yield* h.approved(buy, approvalOf(prepared));
    })
  );
  await h.close();
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { done: true, page_says: "You're In" });
  assert.deepEqual(site.writes, ["pay"]);
  assert.equal(unbegun, 0);
});

test("a run that fails after acting, with a page that does not show it took, is OutcomeUnknown", async () => {
  const site = lumaSite();
  const h = await onLuma({
    ...site.pages,
    // The click that pays went out, then off luma.com; the event's page shows nothing new.
    [`POST /event/${EVENT}/submit`]: () => {
      site.writes.push("pay");
      site.page.open = false;
      return { redirect: "https://bank.example.com/confirm" };
    },
  });
  const result = await h.run(
    Effect.gen(function* flow() {
      const prepared = yield* prepareBuy;
      site.page.open = false;
      return yield* h.approved(buy, approvalOf(prepared));
    })
  );
  await h.close();
  assert.ok(
    result._tag === "Failure" && result.failure instanceof OutcomeUnknown
  );
  // Read back after the step that acted, never run again.
  assert.match(
    result.failure.reason,
    /after the step that acts; the page now says Get Ticket/u
  );
  assert.deepEqual(site.writes, ["pay"]);
});

test("follow on a calendar already followed is refused at prepare; otherwise it follows once", async () => {
  const site = lumaSite();
  const h = await onLuma(site.pages);
  const result = await h.run(
    Effect.gen(function* flow() {
      const prepared = yield* call(prepare, {
        account,
        action: "follow",
        calendar_id: CALENDAR,
      });
      const followed = yield* h.approved(follow, approvalOf(prepared));
      const twice = yield* Effect.result(
        call(prepare, { account, action: "follow", calendar_id: CALENDAR })
      );
      return { followed, prepared, twice };
    })
  );
  await h.close();
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.prepared.shows, {
    approve: { button: "Follow", calendar: "City Tech" },
  });
  assert.deepEqual(result.success.followed, {
    done: true,
    page_says: "Following",
  });
  assert.ok(
    result.success.twice._tag === "Failure" &&
      result.success.twice.failure instanceof UnexpectedPage
  );
  assert.deepEqual(site.writes, ["follow"]);
});

test("check-in opens its guest by email and checks in exactly that guest", async () => {
  const site = lumaSite();
  const h = await onLuma(site.pages);
  const result = await h.run(
    Effect.gen(function* flow() {
      const prepared = yield* call(prepare, {
        account,
        action: "check-in",
        event_id: EVENT,
        guest: GUEST,
      });
      const checked = yield* h.approved(checkIn, approvalOf(prepared));
      return { checked, prepared };
    })
  );
  await h.close();
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.prepared.shows, {
    approve: { event: "Winter meetup", guest: GUEST },
  });
  assert.equal(result.success.checked.done, true);
  assert.deepEqual(site.writes, ["check-in"]);
});

/** A check-in on a page that says `says` once the guest's button was pressed. */
const checkedInWith = async (says: string) => {
  const site = lumaSite();
  site.page.checkedIn = says;
  const h = await onLuma(site.pages);
  const result = await h.run(
    Effect.gen(function* flow() {
      const prepared = yield* call(prepare, {
        account,
        action: "check-in",
        event_id: EVENT,
        guest: GUEST,
      });
      return yield* h.approved(checkIn, approvalOf(prepared));
    })
  );
  await h.close();
  assert.deepEqual(site.writes, ["check-in"]);
  return result;
};

for (const says of [
  "Not checked in",
  "Something went wrong",
  "Couldn't be checked in",
  "Will be checked in when you are online",
  `${GUEST} Will be checked in when you are online`,
  `${GUEST} Checked in when you are online`,
  "12 of 40 checked in. Check In",
  "Checked in: no",
  "Checked in 12 of 40",
  "I checked in my coat",
]) {
  test(`a check-in whose page says "${says}" is OutcomeUnknown, never done`, async () => {
    const result = await checkedInWith(says);
    assert.ok(
      result._tag === "Failure" && result.failure instanceof OutcomeUnknown,
      JSON.stringify(result)
    );
  });
}

for (const says of [
  "Checked in just now",
  `<p>A Guest</p><p>${GUEST}</p><p>Checked in</p>`,
  `${GUEST} Checked in Jan 20 at 7:02 PM`,
]) {
  test(`a check-in whose page says "${says}" is done`, async () => {
    const result = await checkedInWith(says);
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.equal(result.success.done, true);
  });
}

test("the person's ticket comes back as the page states it, never its QR code", async () => {
  const site = lumaSite();
  site.page.button = "You're In";
  const h = await onLuma(site.pages);
  const result = await h.run(call(myTicket, { account, event_id: EVENT }));
  await h.close();
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    event_id: EVENT,
    shown_at: `https://luma.com/event/${EVENT}`,
    status: "You're In",
  });
});

test("changing the account itself is NotPossible, and nothing runs", async () => {
  const site = lumaSite();
  const h = await onLuma(site.pages);
  const result = await h.run(call(accountSettings, { what: "delete" }));
  await h.close();
  assert.ok(result._tag === "Failure" && result.failure instanceof NotPossible);
  assert.deepEqual(h.seen, []);
});

test("a cancellation acts at its first click, after the person allowed it", async () => {
  const site = lumaSite();
  site.page.button = "You're In";
  const h = await onLuma(site.pages);
  const result = await h.run(
    Effect.gen(function* flow() {
      const prepared = yield* call(prepare, {
        account,
        action: "cancel",
        event_id: EVENT,
      });
      const before = [...site.writes];
      const cancelled = yield* h.approved(
        cancelRegistration,
        approvalOf(prepared)
      );
      return { before, cancelled, prepared };
    })
  );
  await h.close();
  assert.ok(result._tag === "Success");
  const { before, cancelled, prepared } = result.success;
  assert.deepEqual(prepared.shows.approve?.host, "Meetup Hosts");
  assert.deepEqual(before, []);
  assert.equal(cancelled.done, true);
  assert.deepEqual(site.writes, ["cancel"]);
});

test("a host that changed between prepare and the action is NotAsAgreed, and nothing is registered", async () => {
  const site = lumaSite();
  site.page.flow = "one-click";
  site.page.button = "One-Click RSVP";
  const h = await onLuma(site.pages);
  const result = await h.run(
    Effect.gen(function* flow() {
      const prepared = yield* prepareRegister;
      site.page.host = "Someone Else";
      return yield* h.approved(register, approvalOf(prepared));
    })
  );
  await h.close();
  assert.ok(result._tag === "Failure" && result.failure instanceof NotAsAgreed);
  assert.deepEqual(site.writes, []);
});

test("a page whose button says the same after submitting is not done", async () => {
  const site = lumaSite();
  site.page.flow = "form";
  site.page.button = "Register";
  const h = await onLuma({
    ...site.pages,
    // Submitted, and the page shows the same button as before: nothing says it took.
    [`POST /event/${EVENT}/submit`]: () => {
      site.page.open = false;
      return { redirect: `/event/${EVENT}` };
    },
  });
  const result = await h.run(
    Effect.gen(function* flow() {
      const prepared = yield* prepareRegister;
      site.page.open = false;
      return yield* h.approved(register, approvalOf(prepared));
    })
  );
  await h.close();
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { done: false, page_says: "Register" });
});

test("a quote prepared for one sign-in is refused for another, even with an allow", async () => {
  const site = lumaSite();
  site.page.flow = "one-click";
  site.page.button = "One-Click RSVP";
  const h = await onLuma(site.pages, ["personal", "work"]);
  const result = await h.run(
    Effect.gen(function* flow() {
      const prepared = yield* prepareRegister;
      return yield* h.approved(register, {
        ...approvalOf(prepared),
        account: "work",
      });
    })
  );
  await h.close();
  assert.ok(
    result._tag === "Failure" && result.failure instanceof QuoteRefused
  );
  assert.deepEqual(site.writes, []);
});

test("an event page without its title is UnexpectedPage", async () => {
  const site = lumaSite();
  site.page.title = "";
  const h = await onLuma(site.pages);
  const result = await h.run(call(registrationForm, { event_id: EVENT }));
  await h.close();
  assert.ok(
    result._tag === "Failure" && result.failure instanceof UnexpectedPage
  );
});
