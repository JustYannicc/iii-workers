// A stand-in for connect and Google, for proving a Google service worker on a real engine with no
// Google account: it serves connect::request, connect::accounts::list and
// connect::services::register, and answers each request from a fake of the service's API.
//
//   III_URL=ws://127.0.0.1:49360 node packages/google-suite/live/stand-in.ts workers/gmail/live/fake.ts
//
// It refuses any engine that is not on this machine: on a shared engine it would take connect's
// function ids from the real connect. Each fake module default-exports a `Fake`.
import { pathToFileURL } from "node:url";

import { Effect, Layer, Predicate } from "effect";
import { implement, layer, runMain, serve } from "iii-effect";
import {
  AccountNotFound,
  listAccounts,
  registerService,
  request,
} from "signalbox-connect/contracts";
import type { Account } from "signalbox-connect/contracts";

import type { Fake } from "./fake.ts";

const url = process.env.III_URL ?? "";
if (
  !/^wss?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/u.test(url)
) {
  console.error(
    "stand-in: set III_URL to an engine on this machine, such as ws://127.0.0.1:49360. It never joins a shared engine."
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
const names = (process.env.STAND_IN_ACCOUNTS ?? "personal,work")
  .split(",")
  .map((each) => each.trim())
  .filter((each) => each !== "");
const accounts: Account[] = names.map((name, index) => ({
  account: name,
  connected_at: "2026-12-01T00:00:00.000Z",
  default: index === 0,
  identity: { id: `stand-in-${name}`, name: `${name}@example.com` },
  labels: [],
  scopes: [],
  service: "google",
  services: fakes.map((fake) => fake.service),
  sign_in_url: `http://127.0.0.1:3111/connect/start?account=${name}`,
  status: "connected",
}));

const notFound = (service: string, account: string | undefined) =>
  new AccountNotFound({
    ...(account === undefined ? {} : { account }),
    available: names,
    service,
    sign_in_url: "http://127.0.0.1:3111/connect",
  });

const requestLive = implement(request, (sent) => {
  const account = sent.account ?? names[0];
  if (account === undefined || !names.includes(account)) {
    return Effect.fail(notFound(sent.service, sent.account));
  }
  const fake = fakes.find((each) => each.service === sent.service);
  const answer = fake?.answer({ ...sent, account }) ?? {
    body: {
      error: {
        code: 404,
        message: `The stand-in has no route for ${sent.method} ${sent.path}.`,
      },
    },
    status: 404,
  };
  return Effect.succeed({ account, ...answer });
});

const listAccountsLive = implement(listAccounts, (given) =>
  Effect.succeed({
    accounts: accounts.filter(
      (each) => given.service === undefined || each.service === given.service
    ),
  })
);

const registerLive = implement(registerService, (service) =>
  Effect.succeed({
    service: service.id,
    sign_in_url: `http://127.0.0.1:3111/connect/start?service=${service.id}`,
  })
);

runMain(
  serve(requestLive, listAccountsLive, registerLive).pipe(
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
