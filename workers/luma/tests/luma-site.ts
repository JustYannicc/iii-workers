// luma.com scripted for the tests, and the worker on web-sessions' own functions against it
// (web-sessions/testing), with approval-gate standing in. The pages have the markup the worker reads
// (an event with its hosts, ticket cards and button; checkout in a dialog; a calendar; a check-in
// page) and record each write a person's session makes. Calls come as the agent harness makes
// them. No engine, no browser, no Luma.
import { Effect, Layer, Schema } from "effect";
import { call, serve } from "iii-effect";
import type { FunctionSpec, IIIWorker } from "iii-effect";
import { layer as keyValueStore } from "iii-effect-adapters/key-value-store";
import { GateStandIn } from "person-approval/testing";
import { withWebSessions } from "web-sessions/testing";
import type { Pages } from "web-sessions/testing";

import { handlers } from "../src/functions.ts";
import { SCOPE } from "../src/record.ts";
import { settings } from "../src/settings.ts";
import { luma } from "../src/site.ts";

const defaults = Schema.decodeUnknownSync(settings.schema)({});

export const SESSION = "session-1";
/** Calls as an agent's turn makes them: the harness names its session on each. */
export const fromAgent = { metadata: { __harness_session: SESSION } };

export const EVENT = "evt-Meetup1";
export const CALENDAR = "cal-CityTech1";
export const GUEST = "ada@example.com";

/** What the scripted pages show; a test changes it between calls. */
export interface Page {
  /** What the check-in page says once the guest's button was pressed. */
  checkedIn: string;
  /** The paid ticket's price on its card. */
  price: string;
  /** Checkout's total, and a second total element when a test adds one. */
  total: string;
  secondTotal: string | null;
  /** The button an event shows the person, and whether its dialog is open. */
  button: string;
  open: boolean;
  following: boolean;
  /** What the event's button does: registers at once, opens a form of questions, or checkout. */
  flow: "one-click" | "form" | "checkout";
  /** The event's day and times beside its calendar card, or null for a page without the card. */
  when: string | null;
  /** The event's title, its hosts, and whether a cancellation is being confirmed. */
  title: string;
  host: string;
  confirming: boolean;
}

const hosts = (page: Page) =>
  `<div class="hosts flex-column"><a class="host-row"><span class="name">${page.host}</span></a></div>`;

const dialog = (page: Page) => {
  if (!page.open) {
    return "";
  }
  const totals =
    page.flow === "checkout"
      ? `<div class="total"><span class="amount">${page.total}</span></div>
         ${page.secondTotal === null ? "" : `<div class="total"><span class="amount">${page.secondTotal}</span></div>`}`
      : "";
  return `<div role="dialog">
      <form method="post" action="/event/${EVENT}/submit">
        <label for="company">Company</label><input id="company" name="company" />
        ${totals}
        <button type="submit">${page.flow === "checkout" ? "Pay" : "Register"}</button>
      </form>
    </div>`;
};

const confirmation = (page: Page) =>
  page.confirming
    ? `<div role="dialog"><form method="post" action="/event/${EVENT}/cancelled"><button type="submit">Yes, cancel</button></form></div>`
    : "";

const cancelling = (page: Page) =>
  page.button === "You're In"
    ? `<form method="post" action="/event/${EVENT}/cancel"><button>Cancel Registration</button></form>`
    : "";

const card = ({ when }: Page) =>
  when === null
    ? ""
    : `<div class="icon-row"><div class="calendar-card"><div class="month">Jan</div><div class="day">20</div></div><div class="title">${when}</div></div>`;

const eventPage = (page: Page) => `<h1>${page.title}</h1>
  ${card(page)}
  ${hosts(page)}${hosts(page)}
  <fieldset class="ticket-type-btn" aria-label="General"><div class="name">General</div><div class="fs-sm">Free</div></fieldset>
  <fieldset class="ticket-type-btn" aria-label="Regular"><div class="name">Regular</div><div class="fs-sm">${page.price}</div>
    <button type="button" aria-label="Increase Quantity">+</button></fieldset>
  <form method="post" action="/event/${EVENT}/start"><div class="cta-wrapper"><div class="cta"><button>${page.button}</button></div></div></form>
  ${cancelling(page)}${dialog(page)}${confirmation(page)}`;

/** The header of /home for a person who is signed in, their account menu closed. */
export const MEMBER = `<nav><a href="/create">Create Event</a>
  <button type="button" aria-expanded="false" aria-label="Account Menu" class="avatar-wrapper flex-center animated"><div class="avatar"></div></button></nav>`;

/** The scripted site, what it shows, and every write a session made on it, by kind. */
export const lumaSite = () => {
  const page: Page = {
    button: "Get Ticket",
    checkedIn: "Checked in",
    confirming: false,
    flow: "checkout",
    host: "Meetup Hosts",
    following: false,
    open: false,
    price: "CHF 39",
    secondTotal: null,
    title: "Winter meetup",
    when: "Wednesday, January 20 19:00 - 21:00",
    total: "CHF 78.00",
  };
  const writes: string[] = [];
  const pages: Pages = {
    [`/calendar/${CALENDAR}`]: () => `<h1>City Tech</h1>
      <form method="post" action="/calendar/${CALENDAR}/follow">
        <button class="lux-button"><span class="label">${page.following ? "Following" : "Follow"}</span></button>
      </form>`,
    [`/check-in/${EVENT}`]: `<h1>Winter meetup</h1>
      <input type="search" name="q" />
      <a href="/check-in/${EVENT}/guest">${GUEST}</a>`,
    [`/check-in/${EVENT}/guest`]: `<h1>Winter meetup</h1>
      <div role="dialog"><span class="email">${GUEST}</span>
        <form method="post" action="/check-in/${EVENT}/done"><button type="submit">Check In</button></form></div>`,
    [`/event/${EVENT}`]: () => eventPage(page),
    "/home": MEMBER,
    [`POST /calendar/${CALENDAR}/follow`]: () => {
      writes.push(page.following ? "unfollow" : "follow");
      page.following = !page.following;
      return { redirect: `/calendar/${CALENDAR}` };
    },
    [`POST /check-in/${EVENT}/done`]: () => {
      writes.push("check-in");
      return `<h1>Winter meetup</h1><div role="dialog">${page.checkedIn}</div>`;
    },
    [`POST /event/${EVENT}/cancel`]: () => {
      page.confirming = true;
      return { redirect: `/event/${EVENT}` };
    },
    [`POST /event/${EVENT}/cancelled`]: () => {
      writes.push("cancel");
      page.confirming = false;
      page.button = "Register";
      return { redirect: `/event/${EVENT}` };
    },
    [`POST /event/${EVENT}/start`]: () => {
      if (page.flow === "one-click") {
        writes.push("register");
        page.button = "You're In";
      } else {
        page.open = true;
      }
      return { redirect: `/event/${EVENT}` };
    },
    [`POST /event/${EVENT}/submit`]: (request) => {
      const company = request.form.company ?? "";
      writes.push(
        page.flow === "checkout" ? "pay" : `register (Company: ${company})`
      );
      page.open = false;
      page.button = "You're In";
      return { redirect: `/event/${EVENT}` };
    },
  };
  return { eventPage: () => eventPage(page), page, pages, writes };
};

/** The worker against the scripted site. Close it after the test. */
export const onLuma = async (
  pages: Pages,
  accounts: readonly string[] = ["personal"],
  failsWith?: (functionId: string) => string | undefined
) => {
  const gate = new GateStandIn();
  const h = await withWebSessions(luma, pages, {
    accounts,
    failsWith,
    functions: Layer.mergeAll(serve(...handlers), serve(gate.consume)).pipe(
      Layer.provide([settings.of(defaults), keyValueStore({ scope: SCOPE })])
    ),
  });
  /** Runs `effect` as the agent harness calls luma's functions. */
  const run = async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
    await h.run(effect, { caller: "harness" });
  return {
    /** A person allows `spec` called with `input`, then the harness runs it. */
    approved: <I, O, E>(spec: FunctionSpec<I, O, E>, input: I) =>
      Effect.suspend(() => {
        gate.allow(spec, input, SESSION);
        return call(spec, input, fromAgent);
      }),
    close: h.close,
    gate,
    run,
    seen: h.seen,
  };
};
