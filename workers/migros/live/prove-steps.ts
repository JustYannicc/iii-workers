// What live/prove.ts needs before it asks for anything: the environment, how it reports, what the
// stand-in website saw, and the account added the way a person adds one, through Connect. Connect's
// page makes the web account (its Connect button, pressed through iii's http worker) and
// web-sessions then signs it in from the vault on the stand-in's sign-in form, for this proof as an
// account manager would (WEB_SESSIONS_MANAGERS).
import {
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

export const web = env("MIGROS_WEB_URL");
const httpWorker = env("III_HTTP_URL");
/** The account's name in Connect and web-sessions; the stand-in shop serves every one as its own. */
export const ACCOUNT = "personal";
/** The site, and the service in Connect: the worker's own name. */
export const SITE = "migros";
/** This proof's worker name while it manages accounts, as WEB_SESSIONS_MANAGERS names it. */
export const MANAGER = "migros-proof";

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

const Write = Schema.Struct({
  body: Schema.Unknown,
  method: Schema.String,
  path: Schema.String,
});
const State = Schema.Struct({
  requests: Schema.Array(Schema.String),
  sessions: Schema.Array(Schema.String),
  writes: Schema.Array(Write),
});

/** What the stand-in website saw: the shop's calls, the writes with their bodies, its sessions. */
export const websiteState = Effect.promise(async () => {
  const answer = await fetch(`${web}/__state`);
  return Schema.decodeUnknownSync(State)(await answer.json());
});

/** One of the stand-in shop's controls (a price, a slot), as a test does in process. */
export const control = (name: string, args: readonly unknown[]) =>
  Effect.promise(
    async () =>
      await fetch(`${web}/__control`, {
        body: JSON.stringify({ args, do: name }),
        method: "POST",
      })
  );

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

/**
 * (a) The worker's site and service, as web-sessions and Connect hold them: Connect offers
 * `migros` as a web service, and web-sessions keeps the site for its owner, so a registration of
 * it from this proof is refused.
 */
const registered = Effect.gen(function* checking() {
  const service = yield* until(
    call(listServices, {}).pipe(
      Effect.map(({ services }) => services.find((s) => s.id === SITE))
    ),
    60
  );
  const taken = yield* outcome(
    call(register, {
      ...defineSite({
        endpoints: [],
        id: SITE,
        name: "Not the migros worker",
        origins: [web],
        pages: ["/"],
        signed_in: { css: "h1", path: "/" },
      }).site,
      contract: CONTRACT,
    })
  );
  verdict(
    "(a) Connect offers migros as a web service, and web-sessions keeps the site for its owner",
    service?.takes === "web" &&
      !taken.ok &&
      taken.failure._tag === "NotAllowed",
    JSON.stringify({ register_from_another_worker: taken, service }, null, 1)
  );
});

/** Pressing Connect on Connect's page, as a person's browser does: same-origin, through http. */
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

/** The web account's state in web-sessions, once it is no longer signing in. */
const settled = until(
  call(listAccounts, { site: SITE }).pipe(
    Effect.map(({ accounts }) =>
      accounts.find((a) => a.account === ACCOUNT && a.state !== "signing_in")
    )
  ),
  240
);

/** The web account as Connect keeps it, once Connect has read web-sessions' list. */
const keptByConnect = until(
  call(connectAccounts, { service: SITE }).pipe(
    Effect.map(({ accounts }) =>
      accounts.find((a) => a.account === ACCOUNT && a.status === "connected")
    )
  ),
  120
);

/** (a) and (b): the site registered, the account made on Connect's page and signed in. */
export const connectAccount = (long: CallOptions) =>
  Effect.gen(function* connecting() {
    yield* registered;
    const pressed = yield* pressConnect;
    for (const [name, value] of [
      ["MIGROS_STANDIN_USER", USER],
      ["MIGROS_STANDIN_PW", PASSWORD],
    ] as const) {
      yield* call(setSecret, { consumers: ["web-sessions"], name, value });
    }
    const started = yield* outcome(
      call(
        signIn,
        {
          account: ACCOUNT,
          login: {
            password: "secret://MIGROS_STANDIN_PW",
            username: "secret://MIGROS_STANDIN_USER",
          },
          site: SITE,
        },
        long
      )
    );
    const account = yield* settled;
    const kept = yield* keptByConnect;
    verdict(
      "(b) the stand-in account, added on Connect's page and signed in from the vault, is connected",
      pressed.status === 200 &&
        account?.state === "connected" &&
        kept !== undefined,
      JSON.stringify(
        { connect: kept, pressed, started, web_sessions: account },
        null,
        1
      )
    );
  });
