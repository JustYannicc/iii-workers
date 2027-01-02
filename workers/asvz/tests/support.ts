// A stand-in for ASVZ, written from the requests its own pages make and the answers they read:
// the timetable search on www.asvz.ch, a lesson, and a member's calls on schalter.asvz.ch. The
// worker's functions run on iii-effect's test layer; the doors to ASVZ answer from here.
// Every name, place, id and number in these answers is made up; only their shapes are ASVZ's.
import { Effect, Layer } from "effect";
import type { WideEvent } from "evlog";
import { call, memoryState, serve, testLayer } from "iii-effect";
import type { MemoryState, ObserverFilter } from "iii-effect";
import { CallFailed } from "iii-effect/contract";
import type { FunctionSpec } from "iii-effect/contract";
import { engineInfo, GateStandIn } from "person-approval/testing";

import {
  AsvzUnavailable,
  lessonEvent,
  SessionRefused,
  SignInRequired,
} from "../src/contracts.ts";
import { functions } from "../src/functions.ts";
import { Public, Session } from "../src/http.ts";
import type { Answer, Request } from "../src/http.ts";
import { paceLayer } from "../src/pace.ts";
import { local } from "../src/raw.ts";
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
 * ASVZ's answer to a request. `lost` stands for one that never arrived (timeout);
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
  /** The pace's gap; the real one is a second, tests use less. */
  readonly gapMs?: number;
  readonly state?: MemoryState;
  readonly guestRouteDown?: () => boolean;
  readonly observers?: (id: string) => readonly ObserverFilter[];
  /** The code this event's raise fails with at the engine, as a timeout or a refusal does. */
  readonly raiseFails?: (id: string) => "TIMEOUT" | "FORBIDDEN" | undefined;
}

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
        options.guestRouteDown?.() === true
          ? Effect.fail(
              new SessionRefused({ account: "guest", reason: "route down" })
            )
          : answer(request, false).pipe(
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
            method:
              intent.request.method === "PATCH" ? "PUT" : intent.request.method,
            path: intent.request.path.slice(API_PATH.length),
            site: "schalter",
          },
          true,
          intent.request.account,
          true
        ),
    }),
    paceLayer(options.gapMs ?? 5)
  );
  // approval-gate with receipts standing in, and the engine saying a gate runs.
  const approvals = serve(gate.consume, engineInfo(true));
  const worker = Layer.mergeAll(functions, approvals).pipe(
    Layer.provide(doors),
    Layer.provide(settings.of({ ...defaults, ...options.settings })),
    Layer.provideMerge(
      testLayer({
        // The test's calls come as an agent's, through the harness, as person-approval requires.
        caller: { worker: "harness" },
        intercept: (made, proceed) => {
          if (
            !made.functionId.startsWith("asvz::on-") &&
            made.functionId !== lessonEvent.id
          ) {
            return proceed;
          }
          raised.push({
            dispatch: made.dispatch,
            event: made.payload,
            id: made.functionId,
          });
          const code = options.raiseFails?.(made.functionId);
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
        observers: options.observers ?? (() => []),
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
  /** A person allows `spec` called with `input`, then the harness runs it. */
  const approved = async <I, O, E>(spec: FunctionSpec<I, O, E>, input: I) => {
    gate.allow(spec, input, SESSION);
    return await run(call(spec, input, fromAgent));
  };
  return { approved, events, gate, raised, run, sent };
};

// ── Answers, in the shapes ASVZ sends them (names and numbers made up) ────────────────────────

export interface LessonFields {
  readonly id?: number;
  readonly eventId?: number;
  readonly starts?: string | undefined;
  readonly ends?: string;
  readonly enrollmentFrom?: string | null;
  readonly enrollmentUntil?: string | null;
  readonly participantCount?: number | null;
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
    participantCount:
      fields.participantCount === undefined ? 12 : fields.participantCount,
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
