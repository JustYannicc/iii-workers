// What live/prove-web.ts needs before it asks for anything: the environment, how it reports, and
// the account added the way a person adds one, through connect. Connect's page makes the web
// account (its Connect button, pressed through iii's http worker) and web-sessions then signs it
// in from the vault, for this proof as an account manager would (WEB_SESSIONS_MANAGERS), as
// web-sessions' own proof does. The first save asks connect where the session is kept, so the
// session is connect's from the start.
import {
  linkKey,
  listAccounts as connectAccounts,
  listServices,
} from "connect/contracts";
import { Effect, Schema } from "effect";
import { call, defineFunction } from "iii-effect";
import type { CallOptions } from "iii-effect";
import {
  CONTRACT,
  listAccounts,
  register,
  signIn,
} from "web-sessions/contracts";
import { defineSite } from "web-sessions/site";

import { PASSWORD, USER } from "./website.ts";

export const env = (name: string) => {
  const value = process.env[name];
  if (value === undefined || value === "") {
    throw new Error(`${name} is not set`);
  }
  return value;
};

export const web = env("AUDIBLE_WEB_URL");
const httpWorker = env("III_HTTP_URL");
/** The account's name: its Audible account in connect, and its web account under the site. */
export const ACCOUNT = "personal";
/** The one site the worker registers with a stand-in website. */
export const SITE = "audible";
/** This proof's worker name while it manages accounts, as WEB_SESSIONS_MANAGERS names it. */
export const MANAGER = "audible-web-proof";

const setSecret = defineFunction({
  description: "Store a secret.",
  id: "secrets::set",
  input: Schema.Struct({
    consumers: Schema.Array(Schema.String),
    name: Schema.String,
    value: Schema.String,
  }),
  output: Schema.Struct({}),
});

/** The engine's batch form: a marker with `error` for an id it does not know. */
export const functionInfo = defineFunction({
  description: "Describe functions.",
  id: "engine::functions::info",
  input: Schema.Struct({ function_ids: Schema.Array(Schema.String) }),
  output: Schema.Struct({
    functions: Schema.Array(
      Schema.Struct({
        error: Schema.optionalKey(Schema.String),
        function_id: Schema.String,
      })
    ),
  }),
});

const State = Schema.Struct({
  returned: Schema.Array(
    Schema.Struct({
      asin: Schema.String,
      reason: Schema.String,
      refund: Schema.String,
    })
  ),
  sessions: Schema.Array(Schema.String),
});
/** What the website stand-in returned and which sessions it handed out. */
export const websiteState = Effect.promise(async () => {
  const answer = await fetch(`${web}/__state`);
  return Schema.decodeUnknownSync(State)(await answer.json());
});

let failures = 0;
/** One check's verdict, with what it saw. */
export const verdict = Object.assign(
  (label: string, ok: boolean, detail: string) => {
    if (!ok) {
      failures += 1;
    }
    console.log(`── ${ok ? "PASS" : "FAIL"} ${label}\n${detail}`);
  },
  { failures: () => failures }
);

const Failed = Schema.Record(Schema.String, Schema.Unknown);

/** A call's outcome as plain JSON: its result, or its failure with the failure's fields. */
export const outcome = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.result,
    Effect.map((r) =>
      r._tag === "Success"
        ? { ok: true as const, value: r.success }
        : {
            failure: Schema.decodeUnknownSync(Failed)(r.failure),
            ok: false as const,
          }
    )
  );

/**
 * (a) The worker's site and service, as web-sessions and connect hold them: connect offers
 * `audible` as a web service, and web-sessions keeps the site for its owner, so a registration
 * of it from this proof is refused.
 */
const registered = Effect.gen(function* checking() {
  const { services } = yield* call(listServices, {});
  const service = services.find((s) => s.id === SITE);
  const taken = yield* outcome(
    call(register, {
      ...defineSite({
        endpoints: [],
        id: SITE,
        name: "Not the audible worker",
        origins: [web],
        pages: ["/"],
        signed_in: { css: "nav", path: "/" },
      }).site,
      contract: CONTRACT,
    })
  );
  verdict(
    "(a) connect offers audible as a web service beside audible-app, and web-sessions keeps the site for its owner",
    service?.takes === "web" &&
      services.some((s) => s.id === "audible-app") &&
      !taken.ok &&
      taken.failure._tag === "NotAllowed",
    JSON.stringify({ register_from_another_worker: taken, service }, null, 1)
  );
});

/** Pressing Connect on connect's page, as a person's browser does: same-origin, through http. */
const pressConnect = Effect.promise(async () => {
  const url = new URL("/connect/start", httpWorker);
  url.search = new URLSearchParams({
    account: ACCOUNT,
    service: SITE,
  }).toString();
  const answer = await fetch(url, {
    headers: { "sec-fetch-site": "same-origin" },
  });
  const page = await answer.text();
  return {
    status: answer.status,
    title: /<h1[^>]*>(?<title>[^<]*)<\/h1>/u.exec(page)?.groups?.title ?? "",
  };
});

/** What `read` finds, asked every half second until it finds something or `tries` run out. */
export const until = <A, E, R>(
  read: Effect.Effect<A | undefined, E, R>,
  tries: number
) =>
  Effect.gen(function* waiting() {
    let found: A | undefined;
    for (let i = 0; i < tries && found === undefined; i += 1) {
      if (i > 0) {
        yield* Effect.sleep("500 millis");
      }
      found = yield* read;
    }
    return found;
  });

/** The web account's state in web-sessions, once it is no longer signing in. */
const settled = until(
  call(listAccounts, { site: SITE }).pipe(
    Effect.map(({ accounts }) =>
      accounts.find((a) => a.account === ACCOUNT && a.state !== "signing_in")
    )
  ),
  240
);

/** The web account as connect keeps it, once connect has read web-sessions' list. */
const keptByConnect = until(
  call(connectAccounts, { service: SITE }).pipe(
    Effect.map(({ accounts }) =>
      accounts.find((a) => a.account === ACCOUNT && a.status === "connected")
    )
  ),
  120
);

/** (a) and (b): the API account linked, the web account made on connect's page and signed in. */
export const connectAccount = (token: string, long: CallOptions) =>
  Effect.gen(function* connecting() {
    yield* registered;
    yield* call(setSecret, {
      consumers: ["connect"],
      name: "AUDIBLE_STANDIN_TOKEN",
      value: token,
    });
    const linked = yield* outcome(
      call(linkKey, {
        account: ACCOUNT,
        secret: "secret://AUDIBLE_STANDIN_TOKEN",
        service: "audible-app",
      })
    );
    const pressed = yield* pressConnect;
    for (const [name, value] of [
      ["AUDIBLE_STANDIN_USER", USER],
      ["AUDIBLE_STANDIN_PW", PASSWORD],
    ] as const) {
      yield* call(setSecret, { consumers: ["web-sessions"], name, value });
    }
    const started = yield* outcome(
      call(
        signIn,
        {
          account: ACCOUNT,
          login: {
            password: "secret://AUDIBLE_STANDIN_PW",
            username: "secret://AUDIBLE_STANDIN_USER",
          },
          site: SITE,
        },
        long
      )
    );
    const account = yield* settled;
    const kept = yield* keptByConnect;
    verdict(
      "(b) the stand-in account, added on connect's page and signed in from the vault, is connected",
      linked.ok &&
        pressed.status === 200 &&
        account?.state === "connected" &&
        kept !== undefined,
      JSON.stringify(
        { connect: kept, linked, pressed, started, web_sessions: account },
        null,
        1
      )
    );
  });
