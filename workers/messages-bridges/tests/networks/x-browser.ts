// X's browser sign-in against stand-ins: X's bridge's provisioning API on loopback, and
// web-sessions' hand-over. Every shape is a real answer's:
// - the bridge's steps are mautrix-twitter v0.2609.0's (pkg/connector/login.go: `start` at
//   L462-L490, `makePINStep` at L643-L670, the complete step at L1694-L1701), served as bridgev2
//   v0.31.0's provisioning answers them (bridgev2/matrix/provisioninglogin.go: `RespSubmitLogin`,
//   a `txn_id` on every step at L527, a step asked again by the submitted step's `txn_id` answering
//   the step after at L372-L376);
// - web-sessions' answers are its hand-over contracts' (workers/web-sessions/src/hand-over-contracts.ts),
//   and its submit is what workers/web-sessions/src/hand-over.ts does at done: the named cookies as
//   a JSON object, the bearer resolved from `auth`, to `to`, and only the answer's top-level `type`,
//   `step_id` and `user_login_id` kept as `next`.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";

import { Effect, Layer, Predicate, Schema } from "effect";
import type { WideEvent } from "evlog";
import {
  call,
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
  SiteUnavailable,
  UnknownSite,
} from "web-sessions/contracts";

import { cancel, step } from "../../src/contracts.ts";
import { Machine } from "../../src/machine.ts";
import { settings } from "../../src/settings.ts";
import { cancelLive, stepLive } from "../../src/sign-in.ts";

export const PREFIX = "fi.mau.twitter.login.";
export const LOGIN = "12345";
export const USER = "@owner:example.org";
export const SECRET = "bridge-secret-never-logged";
/** A marker in each cookie's value: it may reach only the bridge's cookies submit. */
export const COOKIE_MARKER = "MARKERCOOKIE";
export const COOKIES = {
  auth_token: `auth_token=${COOKIE_MARKER}`,
  ct0: `ct0=${COOKIE_MARKER}`,
};
/** The X Chat PIN, a marker too: it may reach only the bridge's PIN submit. */
export const PIN = "7391";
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
const Next = Schema.Struct({
  step_id: Schema.optionalKey(Schema.String),
  type: Schema.String,
  user_login_id: Schema.optionalKey(Schema.String),
});

type Status = typeof handOverStatus.output.Type;

/** X's bridge and web-sessions, stood in, with the worker's step and cancel over them. */
/** A cookies step as the bridge answers it: mautrix-twitter's, or one a test changed. */
interface CookiesStep {
  readonly cookies: {
    readonly extract_js?: string;
    readonly fields: readonly unknown[];
    readonly url: string;
    readonly wait_for_url_pattern?: string;
  };
  readonly instructions: string;
  readonly login_id: string;
  readonly step_id: string;
  readonly txn_id: string;
  readonly type: string;
}

const COOKIE_VALUES = new Map<string, string>(Object.entries(COOKIES));

/** How web-sessions answers the hand-over's start: the tab, or the failure it opened none with. */
export type Opens = "tab" | "SiteUnavailable" | "UnknownSite";

export const xBrowser = async (
  first: CookiesStep = enterCookies,
  opens: Opens = "tab",
  /** How many PINs the bridge answers as wrong before it takes one. */
  wrongPins = 0
) => {
  const paths: string[] = [];
  /** What reached the bridge's cookies submit, in order. */
  const cookiesSent: Record<string, string>[] = [];
  /** What reached the bridge's PIN submit, in order. */
  const pinsSent: Record<string, string>[] = [];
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
      return first;
    }
    if (
      path === `/login/step/attempt/${PREFIX}enter_cookies/cookies` &&
      txn === enterCookies.txn_id
    ) {
      if (!pinAsked) {
        cookiesSent.push(body);
        pinAsked = true;
      }
      return pinStep;
    }
    if (path === `/login/step/attempt/${PREFIX}juicebox_pin/user_input`) {
      pinsSent.push(body);
      if (pinsSent.length <= wrongPins) {
        return wrongPinStep;
      }
      return body.pin === PIN ? completeStep : null;
    }
    if (path === "/login/cancel/attempt" || path === `/logout/${LOGIN}`) {
      return {};
    }
    if (path === "/whoami") {
      return {
        logins: [
          { id: LOGIN, name: "example", state: { state_event: "CONNECTED" } },
        ],
      };
    }
    return null;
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
      const reply = allowed
        ? answer(path, url.searchParams.get("txn_id"), body)
        : null;
      response.writeHead(reply === null ? 403 : 200, {
        "content-type": "application/json",
      });
      response.end(
        JSON.stringify(reply ?? { errcode: "M_FORBIDDEN", error: "no" })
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
  let status: Status = { id: "hand-over-1", state: "waiting" };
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
      const next = Schema.decodeUnknownSync(Next)(await sent.json());
      status = { id: status.id, next, state: "submitted", status: sent.status };
    },
    statusRead,
  };
  const standIns = [
    implement(handOverStart, (input) =>
      Effect.gen(function* starting() {
        started.push(input);
        if (opens === "SiteUnavailable") {
          return yield* new SiteUnavailable({
            reason: "the private tab could not be opened",
            site: input.site,
          });
        }
        if (opens === "UnknownSite") {
          return yield* new UnknownSite({ site: input.site });
        }
        return { id: status.id, tab: "tab-1" };
      })
    ),
    implement(handOverStatus, ({ id }) =>
      Effect.sync(() => {
        statusRead.push(id);
        return status;
      })
    ),
    implement(handOverCancel, ({ id }) =>
      Effect.sync(() => {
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
    cancelLive,
    ...standIns,
    implement(resolve, ({ ref }) =>
      Effect.succeed({
        name: ref,
        value: ref === "secret://BRIDGE" ? SECRET : "",
      })
    )
  ).pipe(
    Layer.provide(
      Layer.succeed(Machine, {
        bridges: [
          { network: "twitter", secret: "secret://BRIDGE", url: bridgeUrl },
        ],
        homeserver: bridgeUrl,
        token: "secret://MATRIX",
        user: USER,
      })
    ),
    Layer.provide(
      settings.of({
        events: false,
        foundSeconds: 1,
        logoutSeconds: 10,
        lookGapSeconds: 1,
        mostAttachmentMegabytes: 1,
        mostWaiting: 100,
        raiseAttempts: 3,
        raisesPerLook: 25,
        reportMinutes: 60,
        retrySeconds: 15,
        stepWaitSeconds: 1,
        sweepMinutes: 30,
        syncSeconds: 1,
      })
    ),
    Layer.provideMerge(
      testLayer({
        caller: { worker: "connect" },
        onEvent: (event) => {
          events.push(event);
        },
        state,
      })
    )
  );
  const advance = async (input: typeof step.input.Type) =>
    await Effect.runPromise(call(step, input).pipe(Effect.provide(worker)));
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
  return {
    advance,
    bridgeUrl,
    closeBridge,
    cookiesSent,
    events,
    paths,
    pinsSent,
    stateCalls,
    stop,
    tryStep,
    web,
  };
};
