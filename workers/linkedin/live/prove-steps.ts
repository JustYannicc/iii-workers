// What live/prove.ts needs before it asks for anything: the environment, how it reports, and the
// account added the way a person adds one, through Connect. Connect's page makes the web account
// (its Connect button, pressed through iii's http worker) and web-sessions then signs it in from
// the vault, for this proof as an account manager would (WEB_SESSIONS_MANAGERS), as audible's
// proof does. The first save asks Connect where the session is kept, so the session is Connect's
// from the start.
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

import { describeLinkedIn } from "../src/site.ts";
import { PASSWORD, USER } from "../tests/stand-in/site.ts";

export const env = (name: string) => {
  const value = process.env[name];
  if (value === undefined || value === "") {
    throw new Error(`${name} is not set`);
  }
  return value;
};

/** The stand-in's origin, which the worker runs with as LINKEDIN_SITE_ORIGIN. */
export const standIn = env("LINKEDIN_SITE_ORIGIN");
const httpWorker = env("III_HTTP_URL");
/** The account's name, in Connect and in web-sessions alike. */
export const ACCOUNT = "personal";
/** The site and its service: the worker's own name. */
export const SITE = "linkedin";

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
  profile: Schema.Struct({
    about: Schema.String,
    headline: Schema.String,
    roles: Schema.Record(Schema.String, Schema.String),
  }),
  writes: Schema.Array(
    Schema.Struct({
      form: Schema.Record(Schema.String, Schema.String),
      path: Schema.String,
    })
  ),
});
/** What the stand-in's profile shows, and every post that changed it. */
export const standInState = Effect.promise(async () => {
  const answer = await fetch(`${standIn}/__state`);
  return Schema.decodeUnknownSync(State)(await answer.json());
});

/** Renames a role on the stand-in, as the person might elsewhere. */
export const renameRole = (id: string, title: string) =>
  Effect.promise(async () => {
    const url = new URL("/__role", standIn);
    url.search = new URLSearchParams({ id, title }).toString();
    await fetch(url, { method: "POST" });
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
 * (a) The worker's site and service, as web-sessions and Connect hold them: Connect offers
 * `linkedin` as a web service in a suite of its own, and web-sessions keeps the site for its
 * owner, so a registration of it from this proof is refused.
 */
const registered = Effect.gen(function* checking() {
  const { services } = yield* call(listServices, {});
  const service = services.find((s) => s.id === SITE);
  const taken = yield* outcome(
    call(register, {
      ...describeLinkedIn(5000),
      contract: CONTRACT,
      name: "Not the linkedin worker",
      origins: [standIn],
    })
  );
  verdict(
    "(a) Connect offers linkedin as a web service of its own suite, and web-sessions keeps the site for its owner",
    service?.takes === "web" &&
      service.suite === SITE &&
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

/** The web account as Connect keeps it, once Connect has read web-sessions' list. */
const keptByConnect = until(
  call(connectAccounts, { service: SITE }).pipe(
    Effect.map(({ accounts }) =>
      accounts.find((a) => a.account === ACCOUNT && a.status === "connected")
    )
  ),
  120
);

/** (a) and (b): the web account made on Connect's page and signed in from the vault. */
export const connectAccount = (long: CallOptions) =>
  Effect.gen(function* connecting() {
    yield* registered;
    const pressed = yield* pressConnect;
    for (const [name, value] of [
      ["LINKEDIN_STANDIN_USER", USER],
      ["LINKEDIN_STANDIN_PW", PASSWORD],
    ] as const) {
      yield* call(setSecret, { consumers: ["web-sessions"], name, value });
    }
    const started = yield* outcome(
      call(
        signIn,
        {
          account: ACCOUNT,
          login: {
            password: "secret://LINKEDIN_STANDIN_PW",
            username: "secret://LINKEDIN_STANDIN_USER",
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
