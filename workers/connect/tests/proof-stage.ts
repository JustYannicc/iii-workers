// A service that answers what a test sets, for the tests of what shows that an account works: its
// check, its sign-in's confirmation and every request, each counted, and connect's token endpoint.
import assert from "node:assert/strict";

import { Effect, Exit } from "effect";
import type { Layer, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { TestClock } from "effect/testing";

import { services } from "../src/accounts.ts";
import { isServiceAccount } from "../src/contracts.ts";
import type { OAuthService, Service } from "../src/contracts.ts";
import { listAccountsLive } from "../src/functions.ts";
import { linkNewKeyLive } from "../src/keys.ts";
import { operatorClients } from "../src/oauth-clients.ts";
import { TokenFetch } from "../src/oauth.ts";
import { SignIns } from "../src/sign-in.ts";
import { makeWorld } from "./harness.ts";
import { clientId, jwt, service as tasks } from "./id-token-provider.ts";

export const CHECK = { path: "/v1/check", query: { limit: "1" } } as const;

/** Signs in with an ID token, so connecting asks the service itself nothing. */
export const signsIn: OAuthService = {
  ...tasks,
  api: { ...tasks.api, check: CHECK },
};

/** A key nobody can name the owner of, and a small read that proves it. */
export const search: Service = {
  api: { base_url: "https://search.example.com", check: CHECK },
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  id: "search",
  name: "Search",
};
export const costly: Service = {
  ...search,
  api: { ...search.api, check: { ...CHECK, costs: "a tenth of a US cent" } },
};

/** What the service answers with, or how it does not. */
export interface Reply {
  readonly body?: Schema.Json;
  readonly headers?: Readonly<Record<string, string>>;
  readonly status?: number;
  readonly thrown?: "offline" | "silent";
}

export interface Answers {
  reply: Reply;
  /** What it answers at its confirm_url, `/userinfo`; without it, `reply`. */
  confirms?: Reply;
  /** What it answers its check with; without it, `reply`. */
  checks?: Reply | undefined;
  /** How long the tokens the service gives last, in seconds, and the status it gives them with. */
  tokenLasts: number;
  /** What it answers one request with, by its address; undefined where the rest here says. */
  at?: (url: URL) => Promise<Reply> | Reply | undefined;
  /** A service that is asked who is signed in, and gives no ID token. */
  idToken: boolean;
  tokenStatus: number;
  /** What the token endpoint answers with in place of a token, whatever tokenStatus says. */
  tokenRefusal?: Reply | undefined;
}

/** A service that answers what the test sets, and counts what it was asked. */
export const stage = (
  intercept?: Parameters<typeof makeWorld>[1],
  settings: Parameters<typeof makeWorld>[0] = {}
) => {
  const world = makeWorld(settings, intercept);
  const asked: string[] = [];
  const answers: Answers = {
    idToken: true,
    reply: {},
    tokenLasts: 40_000_000,
    tokenStatus: 200,
  };
  let tokens = 0;
  const answer = async (input: string | URL | Request, init?: RequestInit) => {
    await Promise.resolve();
    const url = new URL(new Request(input, init).url);
    asked.push(`${url.pathname}${url.search}`);
    const special = {
      "/userinfo": answers.confirms,
      "/v1/check": answers.checks,
      "/v1/me": answers.checks,
    }[url.pathname];
    const reply = (await answers.at?.(url)) ?? special ?? answers.reply;
    if (reply.thrown === "offline") {
      throw new TypeError("fetch failed", {
        cause: Object.assign(new Error("no route"), { code: "ENETUNREACH" }),
      });
    }
    if (reply.thrown === "silent") {
      throw new TypeError("fetch failed");
    }
    const response = Response.json(reply.body ?? {}, {
      headers: reply.headers ?? {},
      status: reply.status ?? 200,
    });
    Object.defineProperty(response, "url", { value: url.href });
    return response;
  };
  const run = async <A, E>(
    effect: Effect.Effect<A, E, Layer.Success<typeof world.layer>>
  ): Promise<A> => {
    const exit = await Effect.runPromise(
      effect.pipe(
        Effect.exit,
        Effect.provide(world.layer),
        Effect.provideService(FetchHttpClient.Fetch, answer),
        // Read as the layer is built, so it is given around it.
        Effect.provideService(TokenFetch, async (url, options) => {
          const form = new URLSearchParams(
            await new Request(url, options).text()
          );
          tokens += 1;
          const { tokenRefusal: refusal } = answers;
          if (refusal?.thrown !== undefined) {
            throw new TypeError("fetch failed");
          }
          if (refusal !== undefined) {
            return Response.json(refusal.body ?? {}, {
              headers: refusal.headers ?? {},
              status: refusal.status ?? 200,
            });
          }
          if (answers.tokenStatus !== 200) {
            return Response.json({}, { status: answers.tokenStatus });
          }
          const token = {
            access_token: `access-${tokens}`,
            expires_in: answers.tokenLasts,
            token_type: "Bearer",
          };
          return Response.json(
            form.get("grant_type") === "client_credentials"
              ? token
              : {
                  ...token,
                  refresh_token: "private-refresh-key",
                  id_token: answers.idToken ? jwt() : undefined,
                }
          );
        }),
        Effect.provide(TestClock.layer())
      )
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    return exit.value;
  };
  return { answers, asked, run, tokensAsked: () => tokens, world };
};

/** The one account as the page is told of it. */
export const row = Effect.gen(function* one() {
  const { accounts } = yield* listAccountsLive.handler({});
  const account = accounts.find(isServiceAccount);
  assert.ok(account);
  return account;
});

export const signIn = (service: OAuthService = signsIn) =>
  Effect.gen(function* signsInTo() {
    yield* services.set(service.id, service);
    yield* operatorClients.set(service.id, { client_id: clientId });
    const sign = yield* SignIns;
    const url = yield* sign.begin(service, "main");
    const state = new URL(url).searchParams.get("state") ?? "";
    return (yield* sign.finish({ code: "example", state })).record;
  });

export const paste = (service: Service, key = "made-up-key", user?: string) =>
  Effect.gen(function* pasteKey() {
    yield* services.set(service.id, service);
    const input = { key, service: service.id };
    return yield* linkNewKeyLive.handler(
      user === undefined ? input : { ...input, user }
    );
  });
