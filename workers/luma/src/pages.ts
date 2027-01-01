// Every step this worker takes on luma.com's pages, in one place, so a page Luma changes is fixed
// here. Each selector is marked by how it is known:
//   SEEN: on Luma's public pages, signed out (an event's page with its ticket card, a calendar's
//         page), December 2026.
//   INFERRED: on a page only a signed-in person sees (the registration dialog, checkout, home,
//         check-in), not seen yet. A run that does not find one fails with PageChanged, which
//         names the step; nothing after it runs.
// An action's steps mark the one step that acts in the person's name (`commits`): web-sessions
// runs nothing past it until the page shows exactly what the person approved, read again by the
// preview right before it. Nothing before it may change anything another person sees: a
// registration by one-click RSVP commits at the event's own button, one with a form at its submit,
// and a cancellation at its first click.
import { Schema } from "effect";
import type { Field, Step } from "web-sessions/contracts";

import { isCheckedIn } from "./checked-in.ts";
import { Action } from "./contracts.ts";

export const eventPage = (eventId: string) => `/event/${eventId}`;
const calendarPage = (calendarId: string) => `/calendar/${calendarId}`;

/** SEEN: the event's title, its ticket card and the button that starts registering. */
const TITLE = "h1";
const TICKET = "fieldset.ticket-type-btn";
const OPEN_TICKET =
  "fieldset.ticket-type-btn:not(.unavailable):not([disabled])";
const CTA = ".cta-wrapper .cta button";
/** SEEN: where a ticket's card writes its price. */
const priceIn = (card: string) => `${card} .fs-sm`;
const ticketCard = (name: string) =>
  `fieldset.ticket-type-btn[aria-label="${name.replaceAll('"', '\\"')}"]`;

/** SEEN: the event's hosts, one block that names them all (the page has it twice, alike). */
const HOSTS = ".hosts.flex-column";

/**
 * SEEN, in the event page's script: the row beside the little calendar card, which says the date and
 * the times. The page comes with an empty one (`shimmer`) and fills it in the browser.
 */
const WHEN = ".icon-row:has(.calendar-card)";
/** The date is filled in, or this page has no such row: then the line goes without one. */
const dated: Step = {
  do: "wait",
  target: {
    css: "body:not(:has(.calendar-card)), .calendar-card .day:not(.shimmer):not(:empty)",
  },
  timeout_ms: 15_000,
};

/** INFERRED: Luma's dialog, its submit button, and where the event page says how the person stands. */
const DIALOG = ".lux-modal, [role='dialog']";
const inDialog = (css: string) => `.lux-modal ${css}, [role='dialog'] ${css}`;
const SUBMIT = inDialog("button[type='submit']");
const STANDING = ".cta-wrapper";
/** INFERRED: checkout's total, which Luma writes as one text with its currency (CHF 78.00). */
const TOTAL = inDialog("[class*='total'] [class*='amount']");
/** INFERRED: the email of the guest the check-in page opened. */
const GUEST_EMAIL = inDialog("[class*='email']");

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

// By a part of the class, whatever a build adds to it (`invites_a1b2`).
const NAMED_INVITATIONS = ":is([class*='invites' i], [class*='invitations' i])";
/**
 * INFERRED: the home page keeps a list even when empty, with one link per row. The innermost
 * element named so, since one around it would count the list itself as a row.
 */
const INVITATIONS = `${NAMED_INVITATIONS}:not(:has(${NAMED_INVITATIONS}))`;

export const invitationSteps: Step[] = [
  { do: "go", path: "/home" },
  {
    as: "invitationList",
    do: "read",
    fields: {
      container: { attr: "class", css: INVITATIONS },
      text: { css: INVITATIONS },
    },
  },
  {
    as: "invitations",
    do: "read",
    each: `${INVITATIONS} > *`,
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
  /** For register and buy: the event's button as the person saw it when prepare read it. */
  button: Schema.optionalKey(Schema.String),
  calendar_id: Schema.optionalKey(Schema.String),
  event_id: Schema.optionalKey(Schema.String),
  guest: Schema.optionalKey(Schema.String),
  /** For register: the button registers at once (one-click RSVP), with no form of questions. */
  oneClick: Schema.optionalKey(Schema.Boolean),
  /** For buy: the ticket's price as its card wrote it when prepare read it, a paid one. */
  price: Schema.optionalKey(Schema.String),
  quantity: Schema.optionalKey(Schema.Int),
  ticket: Schema.optionalKey(Schema.String),
});
export type Plan = typeof PlanSchema.Type;

/** The preview on the event's or calendar's page: what the person approves there. */
export const PREVIEW = "approve";
/** The preview of checkout's total, right before the click that pays. */
export const CHECKOUT = "checkout";
/** The name of the read after acting: what the page then says. */
export const AFTER = "after";
/** SEEN: what a calendar's button says when the person does not follow it. */
export const FOLLOW = "Follow";
const FOLLOWING = "Following";

/** Answering the host's questions only fills in the form the person alone sees. */
const answerSteps = (plan: Plan, marks: { readonly prepares: true }): Step[] =>
  (plan.answers ?? []).map(({ label, value }) => ({
    do: "fill",
    target: { text: label },
    value,
    ...marks,
  }));

/** What the event's page says of the person afterwards, and what its button says now. */
const afterFields = {
  button: { css: CTA },
  status: {
    css: `${STANDING} [role='status'], ${STANDING} h2, ${STANDING} h3`,
  },
  text: { css: STANDING },
};

/**
 * After submitting: the dialog closes once Luma took it (INFERRED), and the event's page then
 * says how the person stands. A dialog that stays (a question left unanswered, a payment that
 * waits) fails the wait, and nothing is reported as done.
 */
const dialogClosed: Step = {
  do: "wait",
  gone: true,
  target: { css: DIALOG },
  timeout_ms: 45_000,
};
const after: Step[] = [
  dialogClosed,
  { as: AFTER, do: "read", fields: afterFields },
];

/** SEEN: the first button on a calendar's page is its Follow button; INFERRED: following, it says so. */
const CALENDAR_BUTTON = "button.lux-button:has(.label)";
const unsettled = `${DIALOG}, [role='alert']:not(:empty), [aria-busy='true']`;
// A field reads the first match. Count all candidates as well, without copying their content.
// A second result, an open dialog or an error alongside it leaves the outcome uncertain.
const resultSteps = (
  selector: string,
  fields: Readonly<Record<string, Field>>
): Step[] => [
  {
    as: "outcomes",
    do: "read",
    each: selector,
    fields: {},
  },
  {
    as: AFTER,
    do: "read",
    fields: {
      ...fields,
      title: { css: `body:not(:has(${unsettled})) ${TITLE}` },
    },
  },
];
const calendarResult = resultSteps(CALENDAR_BUTTON, {
  button: { css: CALENDAR_BUTTON },
  text: { css: `${CALENDAR_BUTTON} .label` },
});
const purchaseResult = resultSteps(STANDING, afterFields);

/** The chosen ticket's card, and the clicks that pick it and set how many: they only build the form. */
const ticketPicks = (plan: Plan, card: string | undefined): Step[] =>
  card === undefined
    ? []
    : [
        { do: "click", prepares: true, target: { css: card } },
        ...Array.from(
          { length: Math.max(0, (plan.quantity ?? 1) - 1) },
          (): Step => ({
            do: "click",
            prepares: true,
            target: { css: `${card} button[aria-label='Increase Quantity']` },
          })
        ),
      ];

/** What the event page's preview reads: the event, when, its button, and the chosen ticket's card. */
// A type, not an interface: a step's fields are a record, which an interface does not satisfy.
type EventFields = Readonly<{
  button: Field;
  event: Field;
  price?: Field;
  ticket?: Field;
  when: Field;
}>;

const eventFields = (card: string | undefined): EventFields => {
  const fields: EventFields = {
    button: { css: CTA },
    event: { css: TITLE },
    when: { css: WHEN },
  };
  return card === undefined
    ? fields
    : {
        ...fields,
        price: { css: priceIn(card) },
        ticket: { css: `${card} .name` },
      };
};

/** INFERRED: what Luma's button says when it registers at once, with no form of questions. */
export const isOneClick = (button: string) =>
  /\bone[\s-]?click\b/iu.test(button);

/** The event's button still says what prepare read, so a click cannot register at once unawares. */
const sameButton = (plan: Plan): Step[] =>
  plan.button === undefined
    ? []
    : [{ css: CTA, do: "expect", equals: true, text: plan.button }];

/** The host the registration goes to, read right before the step that registers. */
const hostPreview = (card: string | undefined): Step => ({
  as: PREVIEW,
  do: "preview",
  fields: { ...eventFields(card), host: { css: HOSTS } },
  recipient: "host",
});

/**
 * One-click RSVP registers at the event's button, so that click is the commit. Otherwise the
 * button opens a form: opening it and answering the host's questions only build what the submit
 * sends, and the submit commits.
 */
const registerSteps = (plan: Plan): Step[] => {
  const card = plan.ticket === undefined ? undefined : ticketCard(plan.ticket);
  const start: Step[] = [
    { do: "go", path: eventPage(plan.event_id ?? "") },
    dated,
    ...sameButton(plan),
    ...ticketPicks(plan, card),
  ];
  if (plan.oneClick === true) {
    return [
      ...start,
      hostPreview(card),
      { commits: true, do: "click", target: { css: CTA } },
      ...after,
    ];
  }
  return [
    ...start,
    { do: "click", prepares: true, target: { css: CTA } },
    { do: "wait", target: { css: DIALOG }, timeout_ms: 15_000 },
    ...answerSteps(plan, { prepares: true }),
    hostPreview(card),
    { commits: true, do: "click", target: { css: SUBMIT } },
    ...after,
  ];
};

const buySteps = (plan: Plan): Step[] => {
  const card = plan.ticket === undefined ? undefined : ticketCard(plan.ticket);
  return [
    { do: "go", path: eventPage(plan.event_id ?? "") },
    dated,
    ...sameButton(plan),
    { as: PREVIEW, do: "preview", fields: eventFields(card) },
    // The ticket still costs what prepare read, so the clicks below open checkout, never a
    // free registration.
    ...(card === undefined || plan.price === undefined
      ? []
      : [
          {
            css: priceIn(card),
            do: "expect",
            equals: true,
            text: plan.price,
          } as const,
        ]),
    ...ticketPicks(plan, card),
    { do: "click", prepares: true, target: { css: CTA } },
    { do: "wait", target: { css: DIALOG }, timeout_ms: 15_000 },
    ...answerSteps(plan, { prepares: true }),
    // Right before the click that pays, with nothing between: what checkout charges in total.
    {
      as: CHECKOUT,
      do: "preview",
      fields: { total: { css: TOTAL } },
      total: { amount: "total", currency: "total" },
    },
    { commits: true, do: "click", target: { css: SUBMIT } },
    dialogClosed,
    ...purchaseResult,
  ];
};

/** An action's steps: go there, show the person what they approve, then act. */
export const actionSteps = (plan: Plan): Step[] => {
  switch (plan.action) {
    case "register": {
      return registerSteps(plan);
    }
    case "buy": {
      return buySteps(plan);
    }
    case "cancel": {
      return [
        { do: "go", path: eventPage(plan.event_id ?? "") },
        dated,
        {
          as: PREVIEW,
          do: "preview",
          fields: {
            event: { css: TITLE },
            host: { css: HOSTS },
            standing: { css: STANDING },
            when: { css: WHEN },
          },
          recipient: "host",
        },
        { commits: true, do: "click", target: { text: "Cancel Registration" } },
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
            button: { css: CALENDAR_BUTTON },
            calendar: { css: TITLE },
          },
          recipient: "calendar",
        },
        // The button whose label the person approved; prepare checks it says what the action needs.
        { commits: true, do: "click", target: { css: CALENDAR_BUTTON } },
        ...calendarResult,
      ];
    }
    case "check-in": {
      // INFERRED throughout: the check-in page's search, the guest's row, its Check In button.
      return [
        { do: "go", path: `/check-in/${plan.event_id ?? ""}` },
        {
          do: "fill",
          prepares: true,
          target: { css: "input[type='search'], input[placeholder*='Search']" },
          value: plan.guest ?? "",
        },
        { do: "click", prepares: true, target: { text: plan.guest ?? "" } },
        // Right before the commit: the event, and the guest it checks in, as the page shows them.
        {
          as: PREVIEW,
          do: "preview",
          fields: { event: { css: TITLE }, guest: { css: GUEST_EMAIL } },
          recipient: "guest",
        },
        // The Check In button of the guest the preview read, in their own panel, never a row's.
        {
          commits: true,
          do: "click",
          target: { css: inDialog("button[type='submit']") },
        },
        { as: AFTER, do: "read", fields: { text: { css: DIALOG } } },
      ];
    }
    default: {
      return [];
    }
  }
};

/**
 * What to read to learn whether an action took effect when its run failed after acting: the
 * event's or the calendar's page, as AFTER. None for check-in, whose page needs a search typed.
 */
export const readBackSteps = (plan: Plan): Step[] | undefined => {
  switch (plan.action) {
    case "follow":
    case "unfollow": {
      return [
        { do: "go", path: calendarPage(plan.calendar_id ?? "") },
        ...calendarResult,
      ];
    }
    case "check-in": {
      return undefined;
    }
    case "buy": {
      return [
        { do: "go", path: eventPage(plan.event_id ?? "") },
        ...purchaseResult,
      ];
    }
    case "register":
    case "cancel": {
      return [
        { do: "go", path: eventPage(plan.event_id ?? "") },
        { as: AFTER, do: "read", fields: afterFields },
      ];
    }
    default: {
      return undefined;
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

/** What the page showed, every preview's fields together (no two previews share a field). */
type Shows = Readonly<Record<string, string | null>>;

/** What the page says afterwards: of the person (or the calendar's button), and the event's button. */
export interface After {
  readonly single: boolean;
  readonly title: string | null;
  readonly text: string | null;
  readonly button: string | null;
  readonly status: string | null;
}

/** What each action is, as the pages show it. */
interface ActionFacts {
  /** What web-sessions records as what the run does: built only from what the page showed. */
  readonly sentence: (shows: Shows) => string;
  /** Why the page does not allow it, if it does not; checked by prepare. */
  readonly refuses?: (shows: Shows, plan: Plan) => string | undefined;
  /** Whether the page afterwards says it took effect. */
  readonly took: (shows: Shows, after: After) => boolean;
}

const named = (shows: Shows) => shows.event ?? shows.calendar ?? "";

// Keep the whole card for the person, but match its status separately from nearby controls.
const registrationStatus = ({ status, button, text }: After) =>
  status ?? button ?? text ?? "";
const joined =
  /^(?:you['’]re in|registered|going|pending approval|waitlisted|on the waitlist)$/iu;
const left =
  /^(?:register|get ticket|request to join|join waitlist|one-click RSVP|not going|registration cancelled|registration canceled)$/iu;

// A checkout must leave a confirmed ticket. A waitlist or a pending request is not a purchase.
// Match the whole card so a retry alongside an old success label cannot confirm payment.
const admitted = /^you['’]re in$/iu;
const bought = (shows: Shows, { single, title, text, button }: After) =>
  single &&
  title !== null &&
  title === shows.event &&
  button !== shows.button &&
  !admitted.test(shows.button ?? "") &&
  (admitted.test(text ?? "") ||
    (button === "Add to Calendar" &&
      /^you['’]re in add to calendar$/iu.test(text ?? "")));

const calendarChanged =
  (from: string, to: string) =>
  (shows: Shows, { single, title, text, button }: After) =>
    single &&
    title !== null &&
    title === shows.calendar &&
    shows.button === from &&
    text === to &&
    button === to;

export const ACTIONS: Readonly<Record<Action, ActionFacts>> = {
  buy: {
    refuses: ({ price, total }) => {
      if ((centsOf(price ?? "") ?? 0) === 0) {
        return "the ticket's price, for a paid ticket";
      }
      return (centsOf(total ?? "") ?? 0) > 0 ? undefined : "checkout's total";
    },
    sentence: (shows) =>
      `Buy ${shows.ticket ?? "a ticket"} for ${named(shows)}, paying ${shows.total ?? ""}`,
    took: bought,
  },
  cancel: {
    sentence: (shows) =>
      `Cancel the registration for ${named(shows)}, hosted by ${shows.host ?? ""}`,
    took: (shows, result) =>
      result.text !== shows.standing && left.test(registrationStatus(result)),
  },
  "check-in": {
    refuses: ({ guest }, plan) =>
      guest?.toLowerCase() === plan.guest?.toLowerCase()
        ? undefined
        : `the guest ${plan.guest ?? ""} opened on the check-in page`,
    sentence: (shows) => `Check ${shows.guest ?? ""} in at ${named(shows)}`,
    // INFERRED: the guest's own panel says it afterwards. Any other words leave it unknown.
    took: ({ guest }, { text }) => isCheckedIn(text ?? "", guest ?? ""),
  },
  follow: {
    refuses: ({ button }) =>
      button === FOLLOW
        ? undefined
        : "the calendar's Follow button (already following?)",
    sentence: (shows) => `Follow the calendar ${named(shows)}`,
    took: calendarChanged(FOLLOW, FOLLOWING),
  },
  register: {
    refuses: ({ price }) =>
      readsFree(price ?? "")
        ? undefined
        : "a ticket whose price reads as free (this one may cost money: prepare buy instead)",
    sentence: (shows) =>
      `Register for ${named(shows)}${shows.ticket === undefined || shows.ticket === null ? "" : `, ${shows.ticket}`}, hosted by ${shows.host ?? ""}`,
    took: (shows, result) => {
      const status = registrationStatus(result);
      return status !== shows.button && joined.test(status);
    },
  },
  unfollow: {
    refuses: ({ button }) =>
      button === FOLLOWING ? undefined : "a calendar the person follows",
    sentence: (shows) => `Unfollow the calendar ${named(shows)}`,
    took: calendarChanged(FOLLOWING, FOLLOW),
  },
};
