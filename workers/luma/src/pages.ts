// Every step this worker takes on luma.com's pages, in one place, so a page Luma changes is fixed
// here. Each selector is marked by how it is known:
//   SEEN: on Luma's public pages, signed out (an event's page with its ticket card, a calendar's
//         page), December 2026.
//   INFERRED: on a page only a signed-in person sees (the registration dialog, checkout, home,
//         check-in), not seen yet. A run that does not find one fails with PageChanged, which
//         names the step; nothing after it runs.
import { Schema } from "effect";
import type { Step } from "web-sessions/contracts";

import { Action } from "./contracts.ts";

export const eventPage = (eventId: string) => `/event/${eventId}`;
const calendarPage = (calendarId: string) => `/calendar/${calendarId}`;

/** SEEN: the event's title, its ticket card and the button that starts registering. */
const TITLE = "h1";
const TICKET = "fieldset.ticket-type-btn";
const OPEN_TICKET =
  "fieldset.ticket-type-btn:not(.unavailable):not([disabled])";
const CTA = ".cta-wrapper .cta button";
const ticketCard = (name: string) =>
  `fieldset.ticket-type-btn[aria-label="${name.replaceAll('"', '\\"')}"]`;

/** INFERRED: Luma's dialog, its submit button, and where the event page says how the person stands. */
const DIALOG = ".lux-modal, [role='dialog']";
const SUBMIT =
  ".lux-modal button[type='submit'], [role='dialog'] button[type='submit']";
const STANDING = ".cta-wrapper";

export const formSteps = (eventId: string): Step[] => [
  { do: "go", path: eventPage(eventId) },
  { as: "event", do: "read", fields: { name: { css: TITLE } } },
  {
    as: "tickets",
    do: "read",
    each: TICKET,
    fields: { name: { css: ".name" }, price: { css: ".fs-sm" } },
  },
  {
    as: "open",
    do: "read",
    each: OPEN_TICKET,
    fields: { name: { css: ".name" } },
  },
  { as: "cta", do: "read", fields: { label: { css: CTA } } },
];

export const ticketSteps = (eventId: string): Step[] => [
  { do: "go", path: eventPage(eventId) },
  { as: "standing", do: "read", fields: { text: { css: STANDING } } },
];

/** INFERRED: the person's home page lists invitations with a link to each. */
export const invitationSteps: Step[] = [
  { do: "go", path: "/home" },
  {
    as: "invitations",
    do: "read",
    each: "[class*='invite']",
    fields: {
      name: { css: "a[href^='/']" },
      url: { attr: "href", css: "a[href^='/']" },
    },
  },
];

/** What prepare gathered for an action, kept with its quote to run the same steps again. */
export const PlanSchema = Schema.Struct({
  action: Action,
  answers: Schema.optionalKey(
    Schema.Array(Schema.Struct({ label: Schema.String, value: Schema.String }))
  ),
  calendar_id: Schema.optionalKey(Schema.String),
  /** For buy: the total as checkout must show it before the click that pays (from prepare). */
  charge: Schema.optionalKey(Schema.String),
  event_id: Schema.optionalKey(Schema.String),
  guest: Schema.optionalKey(Schema.String),
  quantity: Schema.optionalKey(Schema.Int),
  ticket: Schema.optionalKey(Schema.String),
});
export type Plan = typeof PlanSchema.Type;

/** The name of the preview step: what the person approves, as the page shows it. */
export const PREVIEW = "approve";
/** The name of the read after acting: what the page then says. */
export const AFTER = "after";
/** SEEN: what a calendar's button says when the person does not follow it. */
export const FOLLOW = "Follow";
/** What the person also approves that comes from the call, not the page. */
export const ASKED = [
  "answers",
  "calendar_id",
  "event_id",
  "guest",
  "quantity",
  "total",
] as const;

const answerSteps = (plan: Plan): Step[] =>
  (plan.answers ?? []).map(({ label, value }) => ({
    do: "fill",
    target: { text: label },
    value,
  }));

/**
 * After submitting: the dialog closes once Luma took it (INFERRED), and the event's page then
 * says how the person stands. A dialog that stays (a question left unanswered, a payment that
 * waits) fails the wait, and nothing is reported as done.
 */
const after: Step[] = [
  { do: "wait", gone: true, target: { css: DIALOG }, timeout_ms: 45_000 },
  { as: AFTER, do: "read", fields: { text: { css: STANDING } } },
];

/** SEEN: the first button on a calendar's page is its Follow button; INFERRED: following, it says so. */
const CALENDAR_BUTTON = "button.lux-button";

/** What a registration's preview reads: the button and the event, and the chosen ticket's card. */
// A type, not an interface: a step's fields are a record, which an interface does not satisfy.
type RegistrationPreview = Readonly<{
  button: { readonly css: string };
  event: { readonly css: string };
  price?: { readonly css: string };
  ticket?: { readonly css: string };
}>;

/** An action's steps: go there, show the person what they approve, then act. */
export const actionSteps = (plan: Plan): Step[] => {
  switch (plan.action) {
    case "register":
    case "buy": {
      const ticket =
        plan.ticket === undefined ? undefined : ticketCard(plan.ticket);
      let fields: RegistrationPreview = {
        button: { css: CTA },
        event: { css: TITLE },
      };
      if (ticket !== undefined) {
        fields = {
          ...fields,
          price: { css: `${ticket} .fs-sm` },
          ticket: { css: `${ticket} .name` },
        };
      }
      const preview: Step = { as: PREVIEW, do: "preview", fields };
      const more = Math.max(0, (plan.quantity ?? 1) - 1);
      return [
        { do: "go", path: eventPage(plan.event_id ?? "") },
        preview,
        ...(ticket === undefined
          ? []
          : [{ do: "click", target: { css: ticket } } as const]),
        ...Array.from({ length: more }, () => ({
          do: "click" as const,
          target: { css: `${ticket} button[aria-label='Increase Quantity']` },
        })),
        { do: "click", target: { css: CTA } },
        { do: "wait", target: { css: DIALOG }, timeout_ms: 15_000 },
        ...answerSteps(plan),
        // Checkout must show the total the person approved before the click that pays.
        ...(plan.charge === undefined
          ? []
          : [{ css: DIALOG, do: "expect", text: plan.charge } as const]),
        { do: "click", target: { css: SUBMIT } },
        ...after,
      ];
    }
    case "cancel": {
      return [
        { do: "go", path: eventPage(plan.event_id ?? "") },
        {
          as: PREVIEW,
          do: "preview",
          fields: { event: { css: TITLE }, standing: { css: STANDING } },
        },
        { do: "click", target: { text: "Cancel Registration" } },
        { do: "wait", target: { css: DIALOG }, timeout_ms: 15_000 },
        { do: "click", target: { css: SUBMIT } },
        ...after,
      ];
    }
    case "follow":
    case "unfollow": {
      return [
        { do: "go", path: calendarPage(plan.calendar_id ?? "") },
        {
          as: PREVIEW,
          do: "preview",
          fields: {
            button: { css: `${CALENDAR_BUTTON} .label` },
            calendar: { css: TITLE },
          },
        },
        // The button whose label the person approved; prepare checks it says what the action needs.
        { do: "click", target: { css: CALENDAR_BUTTON } },
        {
          as: AFTER,
          do: "read",
          fields: { text: { css: `${CALENDAR_BUTTON} .label` } },
        },
      ];
    }
    case "check-in": {
      // INFERRED throughout: the check-in page's search, the guest's row, its Check In button.
      return [
        { do: "go", path: `/check-in/${plan.event_id ?? ""}` },
        { as: PREVIEW, do: "preview", fields: { event: { css: TITLE } } },
        {
          do: "fill",
          target: { css: "input[type='search'], input[placeholder*='Search']" },
          value: plan.guest ?? "",
        },
        { do: "click", target: { text: plan.guest ?? "" } },
        { do: "click", target: { text: "Check In" } },
        { as: AFTER, do: "read", fields: { text: { css: DIALOG } } },
      ];
    }
    default: {
      return [];
    }
  }
};

const NUMBER =
  /(?<whole>\d{1,3}(?:[ '’.,\u00A0\u202F]\d{3})*|\d+)(?:[.,](?<cents>\d{2}))?(?!\d)/u;

/** A price as Luma writes it (CHF 39, $25.00, €10,50, CHF 1’250.00) in the currency's smallest unit; undefined when it says none. */
export const centsOf = (price: string): number | undefined => {
  const match = NUMBER.exec(price);
  if (match?.groups?.whole === undefined) {
    return undefined;
  }
  const whole = Number(
    match.groups.whole.replaceAll(/[ '’.,\u00A0\u202F]/gu, "")
  );
  return whole * 100 + Number(match.groups.cents ?? "0");
};

/** Whether a price reads as free: "Free" (or the like), or an amount of 0. */
export const readsFree = (price: string) =>
  /\b(?:free|gratis|kostenlos|gratuit)\b/iu.test(price) || centsOf(price) === 0;

/** A total written the way the page wrote one ticket's price: "CHF 39" for 2 is "CHF 78". */
export const totalText = (price: string, cents: number) =>
  price.replace(NUMBER, (number: string) =>
    /[.,]\d{2}$/u.test(number)
      ? `${Math.floor(cents / 100)}${number.at(-3) ?? "."}${String(cents % 100).padStart(2, "0")}`
      : String(cents / 100)
  );

type Shows = Readonly<Record<string, string>>;

/** What each action is, as the pages show it. */
interface ActionFacts {
  /** What web-sessions records as what the run does, from what the person approved. */
  readonly sentence: (shows: Shows) => string;
  /** Why the page does not allow it, if it does not; checked by prepare. */
  readonly refuses?: (shows: Shows) => string | undefined;
  /** Whether the page afterwards says it took effect. */
  readonly took: (shows: Shows, says: string) => boolean;
}

const named = (shows: Shows) => shows.event ?? shows.calendar ?? "";

export const ACTIONS: Readonly<Record<Action, ActionFacts>> = {
  buy: {
    refuses: ({ price }) =>
      (centsOf(price ?? "") ?? 0) > 0
        ? undefined
        : "the ticket's price, for a paid ticket",
    sentence: (shows) =>
      `Buy ${shows.ticket ?? "a ticket"} for ${named(shows)} at ${shows.total ?? shows.price ?? "the price shown"}`,
    took: (shows, says) => says !== shows.button,
  },
  cancel: {
    sentence: (shows) => `Cancel the registration for ${named(shows)}`,
    took: (shows, says) => says !== shows.standing,
  },
  "check-in": {
    sentence: (shows) =>
      `Check ${shows.guest ?? "a guest"} in at ${named(shows)}`,
    took: () => true,
  },
  follow: {
    refuses: ({ button }) =>
      button === FOLLOW
        ? undefined
        : "the calendar's Follow button (already following?)",
    sentence: (shows) => `Follow the calendar ${named(shows)}`,
    took: (_shows, says) => says !== FOLLOW,
  },
  register: {
    refuses: ({ price }) =>
      readsFree(price ?? "")
        ? undefined
        : "a ticket whose price reads as free (this one may cost money: prepare buy instead)",
    sentence: (shows) =>
      `Register for ${named(shows)}${shows.ticket === undefined ? "" : `, ${shows.ticket}`}`,
    took: (shows, says) => says !== shows.button,
  },
  unfollow: {
    refuses: ({ button }) =>
      button !== undefined && button !== FOLLOW
        ? undefined
        : "a calendar the person follows",
    sentence: (shows) => `Unfollow the calendar ${named(shows)}`,
    took: (_shows, says) => says === FOLLOW,
  },
};
