// A stand-in for ASVZ, written from the requests its own pages make and the answers they read:
// the timetable search on www.asvz.ch, a lesson, and a member's calls on schalter.asvz.ch. The
// worker's functions run on iii-effect's test layer; the doors to ASVZ answer from here.
// Every name, place, id and number in these answers is made up; only their shapes are ASVZ's.
import { Effect, Layer } from "effect";
import type { WideEvent } from "evlog";
import { implement, memoryState, serve, testLayer } from "iii-effect";
import type { MemoryState } from "iii-effect";
import { CallFailed } from "iii-effect/contract";
import { engineInfo, GateStandIn } from "person-approval/testing";

import { AsvzUnavailable, SignInRequired } from "../src/contracts.ts";
import { egressStatus, egressVerify, proofsLayer } from "../src/egress.ts";
import { functions } from "../src/functions.ts";
import { Public, Session } from "../src/http.ts";
import type { Answer, Request } from "../src/http.ts";
import { paceLayer } from "../src/pace.ts";
import { local } from "../src/raw.ts";
import { egressRouteNamed } from "../src/route.ts";
import { settings } from "../src/settings.ts";
import type { Settings } from "../src/settings.ts";
import { API_PATH } from "../src/site.ts";

export interface Sent extends Request {
  readonly account?: string | undefined;
  readonly at: number;
  /** Sent as a write the person approved, the request approvedJson built. */
  readonly approved?: boolean;
}

/** What the person approves about the stand-in's lesson, as asvz::lessons::get shows it. */
export const FACTS = {
  account: "personal",
  lesson_id: 800_001,
  place: "Sport Centre East",
  starts: "2026-12-15T08:00:00+01:00",
  title: "Strength Basics",
} as const;

/** The same, for a withdrawal: ASVZ takes it until the lesson's cancel_until. */
export const WITHDRAWAL = {
  ...FACTS,
  cancel_until: "2026-12-14T20:00:00+01:00",
} as const;

/** The agent's turn an approved call comes from, as the harness stamps it. */
export const SESSION = "session-1";
export const fromAgent = { metadata: { __harness_session: SESSION } };

/**
 * ASVZ's answer to a request. `lost` stands for one that never arrived (exit node, timeout);
 * `signed-out` for the session door refusing because the sign-in lapsed.
 */
export type Asvz = (
  request: Request & {
    readonly signedIn: boolean;
    readonly account?: string | undefined;
  }
) => Answer | "lost" | "signed-out";

export const ok = (body: unknown): Answer => ({ body, status: 200 });

export const defaults: Settings = {
  checkEveryMinutes: 10,
  leadSeconds: 120,
  lookAheadDays: 14,
};

export interface Options {
  readonly settings?: Partial<Settings>;
  /** The machine's ASVZ_EGRESS_ROUTE; `home` unless said, empty for none. */
  readonly egressRoute?: string;
  /** The pace's gap; the real one is a second, tests use less. */
  readonly gapMs?: number;
  readonly state?: MemoryState;
  /** Every event raised fails at the engine with this code, as a timeout or a refusal does. */
  readonly raiseFails?: "TIMEOUT" | "FORBIDDEN";
  /** How long a proof of the route is trusted; a minute unless said. */
  readonly proofTrustMs?: number;
  /** The tailscale worker's route: up unless said otherwise, and verified unless said otherwise. */
  readonly route?: {
    readonly up?: boolean | (() => boolean);
    /** The route's status fails with this error instead, as `starting:` and `unknown_route:` do. */
    readonly fails?: string;
    readonly verified?: boolean | (() => boolean);
    /** How long the route takes to answer its status, each time it is asked. */
    readonly slow?: () => number;
  };
}

/** What the stand-in route was asked. */
export interface RouteAsked {
  readonly status: number;
  readonly verify: number;
}

/** The tailscale worker's egress route, as a stand-in for its two functions. */
export const routeStandIn = (
  route: Options["route"],
  asked: { status: number; verify: number }
) =>
  serve(
    implement(egressStatus, () =>
      Effect.sleep(route?.slow?.() ?? 0).pipe(
        Effect.andThen(
          Effect.sync(() => {
            asked.status += 1;
            if (route?.fails !== undefined) {
              throw new Error(route.fails);
            }
            const up = typeof route?.up === "function" ? route.up() : route?.up;
            // The route's whole answer, as the tailscale worker gives it; down, it still names
            // its proxy, which refuses every connection.
            return {
              exit_node: {
                in_use: up !== false,
                name: "home-node",
                online: up !== false,
              },
              proxy: "socks5h://127.0.0.1:1055",
              reason: up === false ? "exit node offline" : null,
              route: "home",
              since: 1_797_000_000,
              up: up !== false,
            };
          })
        )
      )
    ),
    implement(egressVerify, () =>
      Effect.sync(() => {
        asked.verify += 1;
        const verifiedNow =
          typeof route?.verified === "function"
            ? route.verified()
            : route?.verified;
        return {
          address_seen: "198.51.100.7",
          exit_node: "home-node",
          ok: verifiedNow !== false,
          reason: verifiedNow === false ? "traffic left elsewhere" : null,
          route: "home",
        };
      })
    )
  );

/** The worker against a stand-in ASVZ: what it sent, and the events it raised. */
export const standIn = (asvz: Asvz, options: Options = {}) => {
  const sent: Sent[] = [];
  const events: WideEvent[] = [];
  const raised: {
    id: string;
    event: unknown;
    dispatch: "auto" | "remote" | undefined;
  }[] = [];
  const gate = new GateStandIn();
  const answer = (
    request: Request,
    signedIn: boolean,
    account?: string,
    approved = false
  ) =>
    Effect.suspend(
      (): Effect.Effect<Answer, AsvzUnavailable | SignInRequired> => {
        const one: Sent = { ...request, account, at: Date.now() };
        sent.push(approved ? { ...one, approved } : one);
        const answered = asvz({ ...request, account, signedIn });
        if (answered === "lost") {
          return Effect.fail(
            new AsvzUnavailable({ reason: "lost on the way" })
          );
        }
        if (answered === "signed-out") {
          return Effect.fail(
            new SignInRequired({
              account: account ?? "default",
              reason: "the session lapsed",
            })
          );
        }
        return Effect.succeed(answered);
      }
    );
  const doors = Layer.mergeAll(
    Layer.succeed(Public, {
      // The public door has no session to lose.
      send: (request) =>
        answer(request, false).pipe(
          Effect.catchTag("SignInRequired", Effect.die)
        ),
    }),
    Layer.succeed(Session, {
      send: (account, request) => answer(request, true, account),
      // What web-sessions would send: the request the approval was built for.
      sendApproved: (intent) =>
        answer(
          {
            body: intent.request.body ?? null,
            // asvz approves only enrolling (POST) and withdrawing (DELETE).
            method: intent.request.method === "DELETE" ? "DELETE" : "POST",
            path: intent.request.path.slice(API_PATH.length),
            site: "schalter",
          },
          true,
          intent.request.account,
          true
        ),
    }),
    paceLayer(options.gapMs ?? 5),
    proofsLayer(options.proofTrustMs),
    egressRouteNamed(options.egressRoute ?? "home")
  );
  const asked = { status: 0, verify: 0 };
  const route = routeStandIn(options.route, asked);
  // approval-gate with receipts standing in, and the engine saying a gate runs.
  const approvals = serve(gate.consume, engineInfo(true));
  const worker = Layer.mergeAll(functions, route, approvals).pipe(
    Layer.provide(doors),
    Layer.provide(settings.of({ ...defaults, ...options.settings })),
    Layer.provideMerge(
      testLayer({
        // The test's calls come as an agent's, through the harness, as person-approval requires.
        caller: { worker: "harness" },
        intercept: (made, proceed) => {
          if (!made.functionId.startsWith("asvz::on-")) {
            return proceed;
          }
          raised.push({
            dispatch: made.dispatch,
            event: made.payload,
            id: made.functionId,
          });
          const code = options.raiseFails;
          return code === undefined
            ? proceed
            : Effect.fail(
                new CallFailed({
                  code,
                  functionId: made.functionId,
                  message: `the engine answered ${code}`,
                })
              );
        },
        onEvent: (event) => {
          events.push(event);
        },
        state: options.state ?? memoryState(),
      })
    )
  );
  const run = async <A, E>(
    effect: Effect.Effect<A, E, Layer.Success<typeof worker>>
  ) =>
    await Effect.runPromise(
      Effect.result(effect).pipe(Effect.provide(worker), Effect.scoped)
    );
  return { asked, events, gate, raised, run, sent };
};

// ── Answers, in the shapes ASVZ sends them (names and numbers made up) ────────────────────────

export interface LessonFields {
  readonly id?: number;
  readonly eventId?: number;
  readonly starts?: string | undefined;
  readonly ends?: string;
  readonly enrollmentFrom?: string | null;
  readonly enrollmentUntil?: string | null;
  readonly participantCount?: number;
  readonly participantsMax?: number;
  readonly status?: number;
  readonly cancellationDate?: string | null;
  readonly cancellationReason?: string | null;
  readonly rooms?: readonly string[];
  readonly webRegistrationType?: number;
  readonly enrollmentEnabled?: boolean;
  readonly title?: string;
}

/** An answer to GET tn-api/api/Lessons/{id}: ASVZ's shape, made-up data. */
export const lesson = (fields: LessonFields = {}) => ({
  data: {
    baseType: 3,
    cancelationUntil: "2026-12-14T20:00:00+01:00",
    cancellationDate: fields.cancellationDate ?? null,
    cancellationReason: fields.cancellationReason ?? null,
    details: "# Mitbringen\r\nEin grosses Handtuch.",
    ends: fields.ends ?? "2026-12-15T08:55:00+01:00",
    enrollmentEnabled: fields.enrollmentEnabled ?? true,
    enrollmentFrom:
      fields.enrollmentFrom === undefined
        ? "2026-12-14T08:00:00+01:00"
        : fields.enrollmentFrom,
    enrollmentUntil:
      fields.enrollmentUntil === undefined
        ? "2026-12-15T08:00:00+01:00"
        : fields.enrollmentUntil,
    eventId: fields.eventId ?? 700_001,
    externeAnmeldung: false,
    facilities: [
      {
        facilityId: 301,
        name: "Sport Centre East",
        nameShort: "SC E",
        url: "https://www.asvz.ch/facility/301",
      },
    ],
    id: fields.id ?? 800_001,
    instructors: [{ asvzId: 1, name: "Alex Example" }],
    isLiveStream: false,
    language: { code: "de", id: "x", name: "German" },
    languageInfo: "Deutsch",
    levelInfo: "Alle",
    location: null,
    meetingPointInfo: null,
    number: "2026-L-800001",
    participantCount: fields.participantCount ?? 12,
    participantsMax: fields.participantsMax ?? 60,
    requiredSkills: [],
    rooms: fields.rooms ?? ["Hall A"],
    sportId: 501,
    sportName: "Strength",
    starts: fields.starts ?? "2026-12-15T08:00:00+01:00",
    status: fields.status ?? 2,
    subLessons: [],
    title: fields.title ?? "Strength Basics",
    type: 5,
    webRegistrationType: fields.webRegistrationType ?? 6,
  },
});

/** One row of GET www.asvz.ch/asvz_api/event_search: ASVZ's shape, made-up data. */
export const hit = (
  lessonId: number,
  from: string,
  to: string,
  title = "Strength Basics"
) => ({
  cancelled: false,
  event_type_name: "Lektion",
  facility_name: ["Sport Centre East"],
  from_date: from,
  instructor_name: ["Alex Example"],
  // ASVZ's own node id, which is not the lesson's id.
  nid: 930_000 + (lessonId % 1000),
  oe_enabled: true,
  oe_from_date: "2026-12-14T07:00:00Z",
  oe_to_date: from,
  places_free: 48,
  places_max: 60,
  places_taken: 12,
  sport_name: "Strength",
  title,
  to_date: to,
  type: "lesson",
  url: `https://schalter.asvz.ch/tn/lessons/${lessonId}`,
});

export const search = (
  results: readonly unknown[],
  total = results.length
) => ({
  count: { limit: 60, offset: 0, total },
  facets: [
    {
      id: "sport",
      label: "Sport",
      terms: [{ count: 623, label: "Strength", tid: "9001" }],
    },
    {
      id: "facility",
      label: "Facility",
      terms: [{ count: 3864, label: "Sport Centre East", tid: "9002" }],
    },
    {
      id: "weekday",
      label: "Weekday",
      terms: [{ count: 2478, label: "Tuesday", tid: "9003" }],
    },
  ],
  results,
  state: { values: {} },
});

/** A moment `ms` from now in ASVZ's time zone with its offset, as ASVZ writes it. */
export const fromNow = (ms: number) =>
  local(new Date(Date.now() + ms).toISOString());
