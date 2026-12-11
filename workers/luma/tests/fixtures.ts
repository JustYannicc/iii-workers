// Luma's answers as its API reference shows them, trimmed, and the worker on stand-ins: connect
// for Luma's API and the person's feed, iii's web worker for public feeds, iii's state worker in
// memory. No engine, no connect, no Luma.
import { withConnect } from "connect/testing";
import type { Answer, ConnectFailure, Sent } from "connect/testing";
import { Effect, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import { implement, serve } from "iii-effect";
import { layer as keyValueStore } from "iii-effect-adapters/key-value-store";

import { listPending } from "../src/approval.ts";
import { onChange } from "../src/contracts.ts";
import type { Change } from "../src/contracts.ts";
import { webFetch } from "../src/feeds.ts";
import { handlers } from "../src/functions.ts";
import { SCOPE } from "../src/record.ts";
import { service } from "../src/service.ts";
import { settings } from "../src/settings.ts";

const defaults = Schema.decodeUnknownSync(settings.schema)({});

/** What iii's web worker answers for a public feed: a status and a body, or no answer. */
export type WebAnswer =
  | { readonly status: number; readonly body: string }
  | "away";

export interface Options {
  readonly settings?: Partial<typeof defaults>;
  readonly web?: (url: string) => WebAnswer;
  /** Whether raising luma::on-change fails this time, as when the engine refuses the call. */
  readonly raiseFails?: () => boolean;
  /** The calls approval-gate holds, as approval::list-pending lists them; none unless given. */
  readonly held?: readonly HeldCall[];
  /** The worker's clock, in ms since the epoch; the real clock unless given. */
  readonly now?: number;
}

/** A call approval-gate holds for a person, with the decision it recorded, if any. */
export interface HeldCall {
  readonly session_id: string;
  readonly function_id: string;
  readonly arguments_excerpt: unknown;
  readonly decision?: { readonly outcome: string };
}

/** The agent's turn calls come from: the harness names its session on each. */
export const SESSION = "session-1";
export const fromAgent = { metadata: { __harness_session: SESSION } };

/** The worker with its stand-ins; `raised` collects every luma::on-change, `fetched` every URL. */
export const luma = (
  answer: Answer | ConnectFailure | ((sent: Sent) => Answer | ConnectFailure),
  options: Options = {}
) => {
  const raised: Change[] = [];
  const fetched: string[] = [];
  const web = options.web ?? (() => ({ body: "", status: 404 }));
  const standIns = serve(
    implement(onChange, (change) =>
      options.raiseFails?.() === true
        ? Effect.die(new Error("the engine refused the call"))
        : Effect.sync(() => {
            raised.push(change);
            return change;
          })
    ),
    implement(listPending, ({ session_id }) =>
      Effect.succeed({
        pending: (options.held ?? []).filter(
          (record) => record.session_id === session_id
        ),
      })
    ),
    implement(webFetch, ({ url }) =>
      Effect.sync(() => {
        fetched.push(url);
        const reply = web(url);
        return reply === "away"
          ? { error: "network", message: "connection refused", ok: false }
          : { body: reply.body, ok: true, status: reply.status };
      })
    )
  );
  const clock =
    options.now === undefined
      ? Layer.empty
      : Layer.effectDiscard(TestClock.setTime(options.now)).pipe(
          Layer.provideMerge(TestClock.layer())
        );
  const functions = Layer.mergeAll(serve(...handlers), standIns).pipe(
    Layer.provide([
      settings.of({ ...defaults, ...options.settings }),
      keyValueStore({ scope: SCOPE }),
    ]),
    Layer.provide(clock)
  );
  return {
    ...withConnect(functions, answer, { service: service.service }),
    fetched,
    raised,
  };
};

export const ok = (body: unknown): Answer => ({ body, status: 200 });

/** An answer for connect's `download` of a text: the bytes base64-encoded. */
export const text = (body: string): Answer => ({
  body: Buffer.from(body, "utf-8").toString("base64"),
  content_type: "text/calendar; charset=utf-8",
  status: 200,
});

// Times relative to now: the watcher compares with the real clock, so a fixed date would turn the
// hosted event into a past one, and the tests with it, once that date has passed.
const DAY = 24 * 60 * 60 * 1000;
const loaded = Date.now();
/** An instant `days` from when the tests started, as Luma writes it. */
export const inDays = (days: number, hours = 0) =>
  new Date(loaded + days * DAY + hours * 60 * 60 * 1000).toISOString();

export const event = {
  access: "manage",
  calendar_id: "cal-Host1",
  cover_url: "https://images.example.com/c.png",
  created_at: inDays(-30),
  description_md: "Talks and drinks.",
  display_price: null,
  duration_interval: "PT3H",
  end_at: inDays(30, 3),
  geo_address_json: {
    address: "Main Hall",
    city: "Example City",
    country: "Example Country",
    full_address: "Main Hall, Example Street 1, Example City",
    google_maps_place_id: null,
    region: null,
  },
  guest_counts: {
    approved: { guests: 40, tickets: 40 },
    checked_in: { guests: 0, tickets: 0 },
    declined: { guests: 1, tickets: 0 },
    invited: { guests: 3, tickets: 0 },
    pending_approval: { guests: 2, tickets: 0 },
    waitlist: { guests: 0, tickets: 0 },
  },
  hosts: [
    {
      avatar_url: "https://images.example.com/h.png",
      email: "host@example.com",
      id: "usr-H",
      name: "Host",
    },
  ],
  id: "evt-Meetup1",
  location_type: "offline",
  location_visibility: "public",
  max_capacity: 50,
  meeting_url: null,
  name: "Winter meetup",
  platform: "luma",
  registration_open: true,
  require_approval: false,
  spots_remaining: 8,
  start_at: inDays(30),
  tax_config: null,
  timezone: "America/Chicago",
  url: "https://luma.com/winter-meetup",
  user_id: "usr-H",
  visibility: "public",
  waitlist_status: "enabled",
};

export const guest = (
  id: string,
  status: string,
  checkedIn: string | null = null
) => ({
  approval_status: status,
  attribution_params: null,
  check_in_qr_code: `https://luma.com/check-in/evt-Meetup1?pk=g-${id}`,
  eth_address: null,
  event_tickets: [
    {
      amount: 0,
      amount_discount: 0,
      amount_tax: 0,
      checked_in_at: checkedIn,
      currency: null,
      event_ticket_type_id: "ttype-Free",
      id: `tkt-${id}`,
      is_captured: true,
      name: "Free",
    },
  ],
  id: `gst-${id}`,
  invited_at: null,
  joined_at: null,
  phone_number: null,
  registered_at: inDays(-1),
  registration_answers: [
    {
      label: "Company",
      question_id: "q1",
      question_type: "company",
      value: "Example AG",
    },
  ],
  solana_address: null,
  user_email: `${id}@example.com`,
  user_first_name: null,
  user_id: `usr-${id}`,
  user_last_name: null,
  user_name: id,
  utm_source: null,
});

/** A feed with the given events, written as Luma writes them. */
export const ics = (
  events: readonly {
    readonly id: string;
    readonly name: string;
    readonly start: string;
    readonly end: string;
    readonly location?: string;
  }[]
) =>
  [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Luma//EN",
    ...events.flatMap((e) => [
      "BEGIN:VEVENT",
      `DTSTART:${e.start}`,
      `DTEND:${e.end}`,
      `UID:${e.id}@events.lu.ma`,
      `SUMMARY:${e.name}`,
      `DESCRIPTION:Get up-to-date information at: https://luma.com/${e.id.slice(4).toLowerCase()}\\n\\nAd`,
      " dress:\\nSomewhere",
      ...(e.location === undefined ? [] : [`LOCATION:${e.location}`]),
      "STATUS:TENTATIVE",
      "END:VEVENT",
    ]),
    "END:VCALENDAR",
  ].join("\r\n");
