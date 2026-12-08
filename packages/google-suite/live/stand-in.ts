// A stand-in for connect and Google, for proving a Google service worker on a real engine with no
// Google account: it serves connect::request, connect::accounts::get, connect::accounts::list and
// connect::services::register, and answers each request from a fake of the service's API.
//
//   III_URL=ws://127.0.0.1:49360 node packages/google-suite/live/stand-in.ts workers/gmail/live/fake.ts
//
// It refuses any engine that is not on this machine, the default port (where a real engine
// listens), and any engine where connect::request is already served: on a shared engine it would
// take connect's function ids from the real connect. A tunnel to a remote engine looks like this
// machine, so the last check is the one that holds. Each fake module default-exports a `Fake`.
import { pathToFileURL } from "node:url";

import {
  AccountNotFound,
  getAccount,
  listAccounts,
  registerService,
  request,
  ServiceRejected,
  UnknownService,
} from "connect/contracts";
import type { Account } from "connect/contracts";
import { Effect, Layer, Predicate, Schema } from "effect";
import {
  call,
  defineFunction,
  implement,
  layer,
  runMain,
  serve,
} from "iii-effect";

import type { Fake } from "./fake.ts";

const url = process.env.III_URL ?? "";
const local =
  /^wss?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):(?<port>\d+)(?:\/|$)/u.exec(
    url
  );
if (local === null || local.groups?.port === "49134") {
  console.error(
    "stand-in: set III_URL to an engine of your own on this machine, on a port other than 49134, such as ws://127.0.0.1:49360. It never joins a shared engine."
  );
  process.exit(2);
}

const paths = process.argv.slice(2);
if (paths.length === 0) {
  console.error(
    "usage: node packages/google-suite/live/stand-in.ts <fake.ts>..."
  );
  process.exit(2);
}
const isFake = (value: unknown): value is Fake =>
  Predicate.hasProperty(value, "service") &&
  typeof value.service === "string" &&
  Predicate.hasProperty(value, "answer") &&
  typeof value.answer === "function";
const fakes: Fake[] = await Promise.all(
  paths.map(async (path) => {
    const loaded: unknown = await import(pathToFileURL(path).href);
    const fake = Predicate.hasProperty(loaded, "default")
      ? loaded.default
      : undefined;
    if (!isFake(fake)) {
      throw new Error(`${path} does not default-export a Fake`);
    }
    return fake;
  })
);

// Two made-up accounts, each with every faked service on; STAND_IN_ACCOUNTS names others.
const names = [
  ...new Set(
    (process.env.STAND_IN_ACCOUNTS ?? "personal,work")
      .split(",")
      .map((each) => each.trim())
      .filter((each) => each !== "")
  ),
];
// Connect's own rule for an account's name (AccountLabel).
const LABEL = /^[a-z0-9][a-z0-9-]{0,31}$/u;
const badName = names.find((each) => !LABEL.test(each));
if (badName !== undefined || names.length === 0) {
  console.error(
    `stand-in: STAND_IN_ACCOUNTS takes account names (lowercase letters, digits, dashes), such as personal,work${badName === undefined ? "" : `; ${badName} is not one`}.`
  );
  process.exit(2);
}
const SUITE = "google";
const accounts: Account[] = names.map((name, index) => ({
  account: name,
  connected_at: "2026-12-01T00:00:00.000Z",
  default: index === 0,
  identity: { id: `stand-in-${name}`, name: `${name}@example.com` },
  labels: [],
  scopes: [],
  service: SUITE,
  services: fakes.map((fake) => fake.service),
  sign_in_url: `http://127.0.0.1:3111/connect/start?account=${name}`,
  status: "connected",
}));

// What registered, as connect keeps it: a request for any other service is UnknownService.
const registered = new Set<string>();

const requestLive = implement(request, (sent) => {
  const fake = fakes.find((each) => each.service === sent.service);
  if (fake === undefined || !registered.has(sent.service)) {
    return Effect.fail(
      new UnknownService({ known: [...registered], service: sent.service })
    );
  }
  const account = sent.account ?? names[0];
  if (account === undefined || !names.includes(account)) {
    return Effect.fail(
      new AccountNotFound({
        ...(sent.account === undefined ? {} : { account: sent.account }),
        available: names,
        service: SUITE,
        sign_in_url: "http://127.0.0.1:3111/connect",
      })
    );
  }
  const answer = fake.answer({ ...sent, account }) ?? {
    body: {
      error: {
        code: 404,
        message: `The stand-in has no route for ${sent.method} ${sent.path}.`,
      },
    },
    status: 404,
  };
  return Effect.succeed({
    account,
    body: answer.body,
    content_type: answer.content_type ?? null,
    headers: answer.headers ?? {},
    labels: [],
    status: answer.status,
  });
});

// Which account a call would use, as connect answers it: the one named, or the default (the
// first). The service may be the suite or any service that registered.
const getAccountLive = implement(getAccount, (given) => {
  if (given.service !== SUITE && !registered.has(given.service)) {
    return Effect.fail(
      new UnknownService({ known: [...registered], service: given.service })
    );
  }
  const name = given.account ?? names[0];
  const found = accounts.find((each) => each.account === name);
  return found === undefined
    ? Effect.fail(
        new AccountNotFound({
          ...(given.account === undefined ? {} : { account: given.account }),
          available: names,
          service: SUITE,
          sign_in_url: "http://127.0.0.1:3111/connect",
        })
      )
    : Effect.succeed(found);
});

const listAccountsLive = implement(listAccounts, (given) =>
  Effect.succeed({
    accounts: accounts.filter(
      (each) =>
        (given.service === undefined || each.service === given.service) &&
        // Every stand-in account is connected; none waits for a person.
        given.needs_person !== true
    ),
  })
);

const registerLive = implement(registerService, (service) => {
  if (service.suite?.id !== SUITE) {
    return Effect.fail(
      new ServiceRejected({
        reason: `${service.id} is not in the ${SUITE} suite; the stand-in only plays Google`,
      })
    );
  }
  registered.add(service.id);
  return Effect.succeed({
    service: service.id,
    sign_in_url: `http://127.0.0.1:3111/connect/start?service=${service.id}`,
  });
});

// The engine's own listing, to see whether connect is already there.
const listFunctions = defineFunction({
  description: "The engine's functions.",
  id: "engine::functions::list",
  input: Schema.Struct({}),
  output: Schema.Struct({
    functions: Schema.Array(Schema.Struct({ function_id: Schema.String })),
  }),
});

const functions = Layer.unwrap(
  Effect.gen(function* whenAlone() {
    const listed = yield* call(listFunctions, {}).pipe(Effect.orDie);
    if (listed.functions.some((each) => each.function_id === request.id)) {
      return yield* Effect.die(
        new Error(
          `stand-in: ${request.id} is already served on this engine, so this is not an engine of your own; stopping without registering anything.`
        )
      );
    }
    return serve(requestLive, getAccountLive, listAccountsLive, registerLive);
  })
);

runMain(
  functions.pipe(
    Layer.provide(
      layer({
        description:
          "A stand-in for connect and Google, for local proofs only.",
        name: "google-stand-in",
        version: "0.0.0",
      })
    )
  )
);
