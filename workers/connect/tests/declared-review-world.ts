import assert from "node:assert/strict";

import { Effect, Exit } from "effect";
import { implement, serve } from "iii-effect";
import { onTestFinished } from "vitest";

import { signsInAt } from "../src/accounts.ts";
import {
  configurationGet,
  configurationList,
  workersList,
} from "../src/callees.ts";
import type { OAuthService } from "../src/contracts.ts";
import { Declared, judge } from "../src/declared-entries.ts";
import type { Declarations } from "../src/declared-entries.ts";
import { BegunOnPage } from "../src/declared-gate.ts";
import { registerDeclared } from "../src/declared.ts";
import { deliverAllowPageLive, deliverPageLive } from "../src/deliver-page.ts";
import { operatorClients } from "../src/oauth-clients.ts";
import { listServicesLive } from "../src/services.ts";
import { SignIns } from "../src/sign-in.ts";
import { tokenName } from "../src/token-store.ts";
import { makeWorld, open } from "./harness.ts";
import type { WorldOptions } from "./harness.ts";
import type { Provider } from "./provider.ts";

export const PER_ACCOUNT = "SLACK_{ACCOUNT}_USER_TOKEN";
export const FIXED = "SLACK_TEAM_COPY";

export const readOf = (...entries: readonly unknown[]): Declarations => ({
  entries: judge(entries, true),
  file: "read",
  loopback: true,
  outcomes: new Map(),
  suiteRefused: new Map(),
  workerRefused: new Set(),
});

const running = serve(
  implement(workersList, () =>
    Effect.succeed({
      workers: ["slack", "slack-bot"].map((name) => ({
        name,
        status: "connected",
      })),
    })
  ),
  implement(configurationList, () => Effect.succeed({ configurations: [] })),
  implement(configurationGet, ({ id }) => Effect.succeed({ id, value: null }))
);

export const under =
  (declarations: Declarations) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(Declared, declarations),
      Effect.provide(running)
    );

export const tailnetAddress = (host: string, network: string) =>
  `https://${host}.${network}.ts.net`;
const ADDRESS = tailnetAddress("connect", "example");
export const reviewFor = (account: string) => ({
  account,
  url: `${ADDRESS}/connect/deliver?service=slack&account=${account}`,
});
const OPERATOR = { "tailscale-user-login": "op@example.com" };

export const world = (options: WorldOptions = {}) => {
  const made = makeWorld({
    public_address: ADDRESS,
    allow_logins: ["op@example.com"],
    deliver_to: { slack: ["slack"] },
    ...options,
  });
  const opened = open(made);
  onTestFinished(opened.close);
  return { made, run: opened.run };
};

export const accessOf = (made: ReturnType<typeof makeWorld>, account: string) =>
  /"access_token":"(?<token>[^"]+)"/u.exec(
    made.secrets.get(tokenName("slack", account)) ?? ""
  )?.groups?.token;

/** The page's question for one account: its status, body and the one-time token of its form. */
export const ask = (
  account: string,
  headers: Record<string, string> = OPERATOR,
  service = "slack"
) =>
  deliverPageLive.handler({ headers, query_params: { account, service } }).pipe(
    Effect.map((page) => ({
      ...page,
      offer:
        /offer=(?<token>[A-Za-z0-9_-]{32})/u.exec(page.body)?.groups?.token ??
        "",
    }))
  );

/** The person's answer: the form's POST, from `origin`, with the operator's login unless said. */
export const answer = (
  offer: string,
  origin: string = ADDRESS,
  login: Record<string, string> = OPERATOR
) =>
  deliverAllowPageLive.handler({
    headers: { origin, "sec-fetch-site": "same-origin", ...login },
    query_params: { offer },
  });

/** Ask and answer, as a person on the page does. */
export const allow = (account: string, service?: string) =>
  Effect.flatMap(ask(account, OPERATOR, service), (page) => answer(page.offer));

/** The declared row of slack, as connect::services::list answers it. */
export const rowOf = Effect.gen(function* row() {
  const listed = yield* listServicesLive.handler({});
  return listed.services.find(({ id }) => id === "slack")?.declared;
});

export const reviewFixture = (provider: Provider) => {
  const slack: OAuthService = {
    ...provider.service,
    auth: { ...provider.service.auth, client: { type: "operator" } },
    id: "slack",
    name: "Slack",
  };

  const onAllow = (secret: string, reader = "slack", owner = reader) => ({
    deliver_on_allow: { reader, secret },
    description: slack,
    owner,
  });

  const operatorApp = operatorClients.set("slack", {
    client_id: "slack-app",
    signs_in_at: signsInAt(slack.auth),
  });

  /** A sign-in begun on connect's page, as an attempt's link and sign-in-here begin one. */
  const signInOnPage = (account: string, service = slack) =>
    Effect.gen(function* onPage() {
      const signIns = yield* SignIns;
      const started = yield* signIns
        .start(service, account, [], undefined, true)
        .pipe(Effect.provideService(BegunOnPage, true));
      return yield* signIns.finish(provider.consent(started.url));
    });

  /** A world where work is signed in on the page as `person` and allowed, its copy written. */
  const allowedWorld = async (secret: string, id: string, service = slack) => {
    provider.person = { email: `${id}@example.com`, id };
    const opened = world();
    const entry = readOf({ ...onAllow(secret), description: service });
    const exit = await opened.run(
      Effect.gen(function* allowedFirst() {
        yield* operatorApp;
        yield* registerDeclared;
        yield* signInOnPage("work", service);
        const done = yield* allow("work");
        assert.equal(done.status_code, 200, done.body);
      }).pipe(under(entry))
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    assert.ok(opened.made.secrets.has(secret.replace("{ACCOUNT}", "WORK")));
    return { ...opened, entry };
  };

  return { allowedWorld, onAllow, operatorApp, signInOnPage, slack };
};
