// X's browser sign-in against stand-ins: X's bridge's provisioning API on loopback, and
// web-sessions' hand-over. Every shape is a real answer's:
// - the bridge's steps are mautrix-twitter v0.2609.0's (pkg/connector/login.go: `start` at
//   L462-L490, `makePINStep` at L643-L670, the complete step at L1694-L1701), served as bridgev2
//   v0.31.0's provisioning answers them (bridgev2/matrix/provisioninglogin.go: `RespSubmitLogin`,
//   a `txn_id` on every step at L527, a step asked again by the submitted step's `txn_id` answering
//   the step after while live at L372-L380, deletion on error or completion at L521-L532,
//   L552-L560 and L599, then M_NOT_FOUND at L158-L160);
// - the bridge's refusal of the cookies is mautrix-twitter's FI.MAU.TWITTER.BAD_COOKIES (login.go
//   L321-L324, 401) as bridgev2 answers a RespError ({ errcode, error });
// - web-sessions' answers are its hand-over contracts' (workers/web-sessions/src/hand-over-contracts.ts),
//   and its submit is what workers/web-sessions/src/hand-over.ts does at done (`receiveBridgeAnswer`):
//   the named cookies as a JSON object, the bearer resolved from `auth`, to `to`; a refusal kept as
//   its status, with its errcode only when it matches `^[A-Z][A-Z0-9_]{0,63}$` (so no dotted
//   mautrix code); an answer decoded with web-sessions' own `NextStep`, which also reads
//   `complete.user_login_id` (bridgev2/login.go:150,421). A gone hand-over (web-sessions restarted) answers
//   NotAllowed, as `ownerOnly` does for a record it no longer holds; a closed tab ends refused with
//   the reason `runHandOver` gives a tab it can no longer read, and no status.
import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";

import { Effect, Layer, Option, Predicate, Schema } from "effect";
import type { WideEvent } from "evlog";
import {
  call,
  CallFailed,
  defineFunction,
  implement,
  memoryState,
  serve,
  testLayer,
} from "iii-effect";
import { onTestFinished } from "vitest";
import {
  handOverCancel,
  handOverStart,
  handOverStatus,
  NotAllowed,
  SiteUnavailable,
  UnknownSite,
} from "web-sessions/contracts";

import { NextStep } from "../../../web-sessions/src/hand-over-contracts.ts";
import { bring, cancel, confirm, step } from "../../src/contracts.ts";
import { Machine } from "../../src/machine.ts";
import { settings } from "../../src/settings.ts";
import { bringLive, dropBroughtLive } from "../../src/sign-in-bring.ts";
import { confirmLive } from "../../src/sign-in-confirm.ts";
import { unconfirmedAt } from "../../src/sign-in-unconfirmed.ts";
import { cancelLive, stepLive } from "../../src/sign-in.ts";

export const PREFIX = "fi.mau.twitter.login.";
export const LOGIN = "12345";
export const USER = "@owner:example.org";
export const SECRET = "bridge-secret-never-logged";
/** A marker in each cookie's value: it may reach only the bridge's cookies submit. */
export const COOKIE_MARKER = randomUUID().replaceAll("-", "");
export const COOKIES = {
  auth_token: `auth_token=${COOKIE_MARKER}`,
  ct0: `ct0=${COOKIE_MARKER}`,
};
/** The X Chat PIN, a marker too: it may reach only the bridge's PIN submit. */
export const PIN = String(randomInt(6000, 10_000));
export const row = { account: "main", service: "messages-bridges-twitter" };

/** mautrix-twitter's first cookies step (login.go L462-L490), as the bridge answers it. */
export const enterCookies = {
  cookies: {
    fields: [
      { id: "ct0", required: true, sources: [{ name: "ct0", type: "cookie" }] },
      {
        id: "auth_token",
        required: true,
        sources: [{ name: "auth_token", type: "cookie" }],
      },
    ],
    url: "https://x.com/i/flow/login",
  },
  instructions: "Open the Login URL in an Incognito/Private browsing mode.",
  login_id: "attempt",
  step_id: `${PREFIX}enter_cookies`,
  txn_id: "bls_cookies",
  type: "cookies",
};

/**
 * v0.2612.0's cookies step (login.go L595-L629) as bridgev2 v0.34.0's /v3 answers it: the same
 * cookies, and a script that only hides X's Google and Apple buttons (L555-L585).
 */
export const enterCookies2612 = {
  ...enterCookies,
  cookies: {
    ...enterCookies.cookies,
    extract_js: "(() => Promise.resolve({}))()",
  },
};

/** v0.2612.0's page for a check X wants done there first (login.go L786-L835): another step id. */
export const accountAccess2612 = {
  ...enterCookies,
  cookies: {
    fields: [
      ...enterCookies.cookies.fields,
      {
        id: "twid",
        required: true,
        sources: [{ cookie_domain: ".x.com", name: "twid", type: "cookie" }],
      },
    ],
    url: "https://x.com/account/access",
    wait_for_url_pattern: String.raw`^https://x\.com/(home|messages)?([?#].*)?$`,
  },
  step_id: `${PREFIX}account_access`,
};

/** The PIN step after the cookies (login.go L643-L670), for a person with an X Chat PIN. */
const pinStep = {
  instructions:
    "To retrieve your encrypted messages, please enter your passcode below. For more information see: https://help.x.com/en/using-x/about-chat",
  login_id: "attempt",
  step_id: `${PREFIX}juicebox_pin`,
  txn_id: "bls_pin",
  type: "user_input",
  user_input: {
    fields: [
      {
        description: "",
        id: "pin",
        max_length: 4,
        min_length: 4,
        name: "Passcode",
        pattern: "^[0-9]{4}$",
        type: "2fa_code",
      },
    ],
  },
};

/** v0.2612.0's PIN step (login.go L944-L960): the field is a password now. */
export const pinStep2612 = {
  ...pinStep,
  user_input: {
    fields: pinStep.user_input.fields.map((field) => ({
      ...field,
      type: "password",
    })),
  },
};

/** The PIN step again after a wrong PIN (login.go L919-L935, handleRecoverPasscodeError). */
const wrongPinStep = {
  ...pinStep,
  instructions: `Invalid passcode. You have 9 guesses remaining.\n\n${pinStep.instructions}`,
};

const completeStep = {
  complete: { user_login_id: LOGIN },
  instructions: "",
  login_id: "attempt",
  step_id: `${PREFIX}complete`,
  txn_id: "bls_done",
  type: "complete",
};

const resolve = defineFunction({
  description: "Stand-in for iii's secrets worker.",
  id: "secrets::resolve",
  input: Schema.Struct({ ref: Schema.String }),
  output: Schema.Struct({ name: Schema.String, value: Schema.String }),
});

const Body = Schema.fromJsonString(Schema.Record(Schema.String, Schema.String));
const ErrorAnswer = Schema.Struct({
  errcode: Schema.String,
  error: Schema.String,
});
/** The error codes web-sessions passes on (hand-over.ts, `receiveBridgeAnswer`). */
const PASSED_ON = /^[A-Z][A-Z0-9_]{0,63}$/u;

/** mautrix-twitter's refusal of cookies X did not take (login.go L321-L324), answered with 401. */
const badCookies = {
  errcode: "FI.MAU.TWITTER.BAD_COOKIES",
  error:
    "X rejected those cookies. Please log in again and export a fresh set.",
};

// mautrix-twitter v0.2609.0 pkg/connector/login.go:276-280.
const locked = {
  errcode: "FI.MAU.TWITTER.JUICEBOX_LOCKED",
  error: "Too many incorrect passcode attempts. X Chat is locked.",
};

type Status = typeof handOverStatus.output.Type;

/** X's bridge and web-sessions, stood in, with the worker's step and cancel over them. */
/** A cookies step as the bridge answers it: mautrix-twitter's, or one a test changed. */
interface CookiesStep {
  readonly cookies: {
    readonly extract_js?: string;
    readonly fields: readonly unknown[];
    readonly hidden?: boolean;
    readonly js_required?: boolean;
    readonly user_agent?: string;
    readonly url: string;
    readonly wait_for_url_pattern?: string;
  };
  readonly instructions: string;
  readonly login_id: string;
  readonly step_id: string;
  readonly txn_id: string;
  readonly type: string;
}

/** What web-sessions answers for a hand-over it no longer holds (hand-over.ts, `ownerOnly`). */
const notHeld = () =>
  new NotAllowed({
    reason: "only the worker that started this hand-over may use it",
    site: "messages-bridges-twitter",
  });

const COOKIE_VALUES = new Map<string, string>(Object.entries(COOKIES));

/**
 * How web-sessions answers the hand-over's start: the tab, or the failure it opened none with,
 * a SiteUnavailable whose kind alone tells whether to try again (hand-over.ts).
 */
export type Opens =
  | "tab"
  | "UnknownSite"
  | "NotAllowed"
  | { readonly SiteUnavailable: SiteUnavailable["kind"] };

export interface XBrowser {
  /** What the ids of its hand-overs start with, where a test needs them unlike another's. */
  readonly tabs?: string;
  /** A direct refusal before the first step, on either network. */
  readonly pinFailure?: { readonly status: number; readonly errcode: string };
  readonly flowsFailure?: { readonly status: number; readonly errcode: string };
  readonly network?: "whatsapp" | "twitter";
  /** The bridge's first step: mautrix-twitter's cookies step, or one a test changed. */
  readonly first?: CookiesStep;
  readonly opens?: Opens;
  /** How many PINs the bridge answers as wrong before it takes one. */
  readonly wrongPins?: number;
  readonly retryInstructions?: string;
  readonly pinComplete?: {
    readonly complete?: { readonly user_login_id: string };
  };
  /** What the bridge answers the cookies with: X's PIN step, done, or a refusal of the cookies. */
  readonly afterCookies?:
    | "pin"
    | "pin_2612"
    | "complete"
    | "bad_cookies"
    | "cookies_again"
    | "account_access";
  /** What the bridge refuses the cookies with instead, by status and code. */
  readonly cookiesFailure?: {
    readonly status: number;
    readonly errcode: string;
  };
  /** The person's own sign-in waiting in iii's secrets: its text, or the code its read fails with. */
  readonly own?: string | { readonly code: string };
  /** The secrets call that fails, while the others answer. */
  readonly secretsFail?: "secrets::get" | "secrets::delete";
}

const Stored = Schema.Struct({
  expected: Schema.NullOr(Schema.String),
  consumers: Schema.Array(Schema.String),
  name: Schema.String,
  value: Schema.String,
});

/** Where a sign-in from the person's own browser waits (src/sign-in-waiting.ts). */
export const OWN = "MESSAGES_BRIDGES_TWITTER_SIGN_IN";

export const xBrowser = async ({
  first = enterCookies,
  flowsFailure,
  pinFailure,
  network = "twitter",
  opens = "tab",
  wrongPins = 0,
  retryInstructions = wrongPinStep.instructions,
  pinComplete,
  afterCookies = "pin",
  cookiesFailure,
  own,
  secretsFail,
  tabs = "hand-over",
}: XBrowser = {}) => {
  /** What waits in iii's secrets now, and every name deleted there, in order. */
  let held = own;
  let heldSince = new Date().toISOString();
  const deleted: string[] = [];
  /** Every call that leaves the worker, by id, in order, those that fail included. */
  const secretCalls: string[] = [];
  const paths: string[] = [];
  /** What reached the bridge's cookies submit, in order. */
  const cookiesSent: Record<string, string>[] = [];
  /** What reached the bridge's PIN submit, in order. */
  const pinsSent: Record<string, string>[] = [];
  let active = false;
  let connected = false;
  let pinAsked = false;
  const answer = (
    path: string,
    txn: string | null,
    body: Record<string, string>
  ) => {
    if (path === "/login/flows") {
      return {
        flows: [
          {
            description: "Log in with your X account using your cookies",
            id: "cookies",
            name: "Cookies",
          },
        ],
      };
    }
    if (path === "/login/start/cookies") {
      active = true;
      pinAsked = false;
      return first;
    }
    if (path === "/whoami") {
      return {
        logins: connected
          ? [
              {
                id: LOGIN,
                name: "example",
                state: { state_event: "CONNECTED" },
              },
            ]
          : [],
      };
    }
    if (path === `/logout/${LOGIN}` && connected) {
      connected = false;
      return {};
    }
    if (!active) {
      return null;
    }
    if (
      path === `/login/step/attempt/${PREFIX}enter_cookies/cookies` &&
      // Optional at the bridge: checked only when given (provisioninglogin.go L372-L386).
      (txn === null || txn === enterCookies.txn_id)
    ) {
      // Asked again by the same txn_id, the bridge answers what it went on to, once more.
      if (!pinAsked) {
        cookiesSent.push(body);
        pinAsked = true;
      }
      return {
        account_access: accountAccess2612,
        bad_cookies: badCookies,
        complete: completeStep,
        cookies_again: first,
        pin: pinStep,
        pin_2612: pinStep2612,
      }[afterCookies];
    }
    if (
      pinAsked &&
      path === `/login/step/attempt/${PREFIX}juicebox_pin/user_input`
    ) {
      pinsSent.push(body);
      if (pinsSent.length <= wrongPins) {
        return { ...pinStep, instructions: retryInstructions };
      }
      return body.pin === PIN ? completeStep : locked;
    }
    if (path === "/login/cancel/attempt") {
      active = false;
      return {};
    }
    return null;
  };
  /** The refusal a test asked for at this path, as things stand; none otherwise. */
  const failureAt = (path: string) => {
    if (path === "/login/flows") {
      return flowsFailure;
    }
    if (!active) {
      return;
    }
    if (path.endsWith("enter_cookies/cookies")) {
      return cookiesFailure;
    }
    return pinAsked && path.endsWith("juicebox_pin/user_input")
      ? pinFailure
      : undefined;
  };
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    const path = url.pathname.replace(/^\/_matrix\/provision\/v3/u, "");
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    request.on("end", () => {
      paths.push(path);
      const raw = Buffer.concat(chunks).toString();
      const body = raw === "" ? {} : Schema.decodeUnknownSync(Body)(raw);
      const allowed =
        request.headers.authorization === `Bearer ${SECRET}` &&
        url.searchParams.get("user_id") === USER;
      const failure = failureAt(path);
      if (failure !== undefined) {
        active = false;
        response.writeHead(failure.status, {
          "content-type": "application/json",
        });
        response.end(JSON.stringify({ errcode: failure.errcode, error: "" }));
        return;
      }
      const reply = allowed
        ? answer(path, url.searchParams.get("txn_id"), body)
        : null;
      if (reply === completeStep || reply === badCookies || reply === locked) {
        active = false;
        connected = reply === completeStep;
      }
      let code = reply === locked ? 403 : 200;
      if (reply === null) {
        code = allowed ? 404 : 401;
      }
      if (reply === badCookies) {
        code = 401;
      }
      response.writeHead(code, {
        "content-type": "application/json",
      });
      const result =
        reply === completeStep && pinComplete !== undefined
          ? {
              login_id: completeStep.login_id,
              step_id: completeStep.step_id,
              type: "complete",
              ...pinComplete,
            }
          : reply;
      response.end(
        JSON.stringify(
          result ??
            (allowed
              ? { errcode: "M_NOT_FOUND", error: "Login not found" }
              : { errcode: "M_UNKNOWN_TOKEN", error: "Invalid auth token" })
        )
      );
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  /** The bridge stops answering: every later request finds nothing there. */
  const closeBridge = () => {
    server.closeAllConnections();
    server.close();
  };
  onTestFinished(closeBridge);
  const address = server.address();
  assert.ok(Predicate.isNotNull(address) && !Predicate.isString(address));
  const bridgeUrl = `http://127.0.0.1:${address.port}`;

  const started: (typeof handOverStart.input.Type)[] = [];
  const statusRead: string[] = [];
  const cancelled: string[] = [];
  let status: Status = { id: `${tabs}-1`, state: "waiting" };
  let gone = false;
  const web = {
    cancelled,
    /** Settles the hand-over without reaching the bridge, as web-sessions does. */
    settle: (settled: Status) => {
      status = settled;
    },
    started,
    /** The tab reached done: the named cookies go to the bridge, as web-sessions sends them. */
    submit: async () => {
      const [start] = started;
      assert.ok(start !== undefined);
      const target = new URL(start.to.path, start.to.origin);
      target.search = new URLSearchParams(
        Object.entries(start.to.query ?? {})
      ).toString();
      const bearer = start.auth === "secret://BRIDGE" ? SECRET : "";
      const sent = await fetch(target, {
        body: JSON.stringify(
          Object.fromEntries(
            start.fields.map((field) => [
              field.name,
              COOKIE_VALUES.get(field.key) ?? "",
            ])
          )
        ),
        headers: {
          authorization: `Bearer ${bearer}`,
          "content-type": "application/json",
        },
        method: "POST",
      });
      const answered: unknown = await sent.json();
      const refusal = Schema.decodeUnknownOption(ErrorAnswer)(answered);
      if (Option.isSome(refusal)) {
        const kept = PASSED_ON.test(refusal.value.errcode);
        const refused = {
          id: status.id,
          reason: `the bridge refused the sign-in (HTTP ${sent.status})`,
          state: "refused",
          status: sent.status,
        } as const;
        status = kept
          ? { ...refused, errcode: refusal.value.errcode }
          : refused;
        return;
      }
      const { complete, ...details } =
        Schema.decodeUnknownSync(NextStep)(answered);
      const next =
        complete === undefined
          ? details
          : { ...details, user_login_id: complete.user_login_id };
      status = { id: status.id, next, state: "submitted", status: sent.status };
    },
    statusRead,
    /** web-sessions no longer holds the hand-over: it restarted, or let it go. */
    vanish: () => {
      gone = true;
    },
  };
  const standIns = [
    implement(handOverStart, (input) =>
      Effect.gen(function* starting() {
        started.push(input);
        // Every hand-over has an id of its own.
        status = { id: `${tabs}-${started.length}`, state: "waiting" };
        if (
          opens !== "tab" &&
          opens !== "UnknownSite" &&
          opens !== "NotAllowed"
        ) {
          const failure = { reason: "unavailable", site: input.site };
          return yield* new SiteUnavailable(
            opens.SiteUnavailable === undefined
              ? failure
              : { ...failure, kind: opens.SiteUnavailable }
          );
        }
        if (opens === "UnknownSite") {
          return yield* new UnknownSite({ site: input.site });
        }
        if (opens === "NotAllowed") {
          return yield* new NotAllowed({
            reason:
              "the operator has not listed this origin for messages-bridges in WEB_SESSIONS_HAND_OVER",
            site: input.site,
          });
        }
        return { id: status.id, tab: "tab-1" };
      })
    ),
    implement(handOverStatus, ({ id }) =>
      Effect.gen(function* reading() {
        statusRead.push(id);
        return gone ? yield* notHeld() : status;
      })
    ),
    implement(handOverCancel, ({ id }) =>
      Effect.gen(function* cancelling() {
        if (gone) {
          return yield* notHeld();
        }
        cancelled.push(id);
        const waiting = status.state === "waiting";
        if (waiting) {
          status = { id, state: "cancelled" };
        }
        return { cancelled: waiting };
      })
    ),
  ];

  const events: WideEvent[] = [];
  /** Every call of iii's state, reads and writes alike, with what it carried and answered. */
  const stateCalls: {
    readonly id: string;
    readonly payload: unknown;
    readonly answer: unknown;
  }[] = [];
  const stored = memoryState();
  // The test engine offers every call to the state stand-in first; only a state function answers.
  const state: typeof stored = (id, payload) => {
    const reply = stored(id, payload);
    if (reply !== undefined) {
      stateCalls.push({ answer: reply, id, payload });
    }
    return reply;
  };
  const worker = serve(
    stepLive,
    bringLive,
    dropBroughtLive,
    confirmLive,
    cancelLive,
    ...standIns,
    implement(resolve, ({ ref }) =>
      Effect.succeed({
        name: ref,
        value: ref === "secret://BRIDGE" ? SECRET : "",
      })
    )
  ).pipe(
    Layer.provideMerge(
      Layer.succeed(Machine, {
        bridges: [{ network, secret: "secret://BRIDGE", url: bridgeUrl }],
        homeserver: bridgeUrl,
        token: "secret://MATRIX",
        user: USER,
      })
    ),
    Layer.provideMerge(
      settings.of({
        events: false,
        foundSeconds: 1,
        healthMinutes: 5,
        logoutSeconds: 10,
        lookGapSeconds: 1,
        mostAttachmentMegabytes: 1,
        mostWaiting: 100,
        raiseAttempts: 3,
        raisesPerLook: 25,
        reportMinutes: 60,
        retrySeconds: 15,
        stepWaitSeconds: 1,
        handOverHours: 24,
        sweepMinutes: 30,
        syncSeconds: 1,
      })
    ),
    Layer.provideMerge(
      testLayer({
        caller: { worker: "connect" },
        // iii's secrets worker for the waiting sign-in, with the codes the real one answers: a name
        // it does not hold is SECRET_NOT_FOUND (iii-hq/workers secrets/src/store.rs,
        // `authorized_record`); a worker deletes one it alone reads (functions.rs, `delete`).
        intercept: ({ functionId, payload }, proceed) => {
          const asked = JSON.stringify(payload);
          secretCalls.push(functionId);
          if (functionId === secretsFail) {
            return Effect.fail(
              new CallFailed({
                code: "SECRET_BACKEND_UNAVAILABLE",
                functionId,
                message: "stand-in",
              })
            );
          }
          // Metadata alone: a fingerprint that changes with the value (store.rs, `SecretMeta`).
          if (functionId === "secrets::get") {
            return Effect.succeed(
              Predicate.isString(held)
                ? {
                    consumers: ["messages-bridges"],
                    fingerprint: `mark-${held.length}`,
                    updated_at: heldSince,
                  }
                : null
            );
          }
          // A worker's own secret, against what it read; a plain set is taken from no worker.
          if (functionId === "secrets::compare-and-set") {
            const given = Schema.decodeUnknownSync(Stored)(payload);
            assert.equal(given.name, OWN);
            assert.deepEqual(given.consumers, ["messages-bridges"]);
            const now = Predicate.isString(held) ? held : null;
            if (given.expected !== now) {
              return Effect.succeed({ swapped: false });
            }
            held = given.value;
            // A later time for each write, however fast they come.
            heldSince = new Date(
              Math.max(Date.now(), Date.parse(heldSince) + 1)
            ).toISOString();
            return Effect.succeed({ swapped: true });
          }
          if (functionId === "secrets::delete") {
            deleted.push(asked);
            held = undefined;
            return Effect.succeed({ deleted: true });
          }
          if (functionId !== "secrets::resolve" || !asked.includes(OWN)) {
            return proceed;
          }
          return Predicate.isString(held)
            ? Effect.succeed({ name: OWN, value: held })
            : Effect.fail(
                new CallFailed({
                  code: held?.code ?? "SECRET_NOT_FOUND",
                  functionId,
                  message: "stand-in",
                })
              );
        },
        onEvent: (event) => {
          events.push(event);
        },
        state,
      })
    )
  );
  const advance = async (input: typeof step.input.Type) =>
    await Effect.runPromise(call(step, input).pipe(Effect.provide(worker)));
  /** Runs an effect of the worker's on the same stand-ins and state, as the worker would. */
  const run = async <A, E>(
    effect: Effect.Effect<A, E, Layer.Success<typeof worker>>
  ) => await Effect.runPromise(effect.pipe(Effect.provide(worker)));
  /** A step that may fail: its exit, failure included, as the caller receives it. */
  const tryStep = async (input: typeof step.input.Type) =>
    await Effect.runPromise(
      Effect.exit(call(step, input)).pipe(Effect.provide(worker))
    );
  const stop = async (signInId: string) =>
    await Effect.runPromise(
      call(cancel, { ...row, sign_in_id: signInId }).pipe(
        Effect.provide(worker)
      )
    );
  /** The person's answer to whose account it is, as connect passes it on. */
  const waits = unconfirmedAt(row).pipe(Effect.map((each) => each?.sign_in));
  /** The person's answer to the one that waits now, or to another they still have on screen. */
  const answers = async (yes: boolean, seen?: string) =>
    await Effect.runPromise(
      Effect.gen(function* answering() {
        const signIn = seen ?? (yield* waits) ?? "none waits";
        return yield* call(confirm, { ...row, sign_in: signIn, yes });
      }).pipe(Effect.provide(worker))
    );
  const brings = async (cookies: (typeof bring.input.Type)["secret_cookies"]) =>
    await Effect.runPromise(
      call(bring, { secret_cookies: cookies, service: row.service }).pipe(
        Effect.provide(worker)
      )
    );
  return {
    advance,
    answers,
    brings,
    bridgeUrl,
    closeBridge,
    connected: () => connected,
    cookiesSent,
    deleted,
    events,
    /** The person's browser sends its sign-in, again or for the first time. */
    send: (value: string, since = new Date()) => {
      held = value;
      heldSince = since.toISOString();
    },
    paths,
    pinsSent,
    run,
    secretCalls,
    stateCalls,
    stop,
    tryStep,
    web,
  };
};
