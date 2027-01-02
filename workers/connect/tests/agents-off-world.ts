// One account's life at Google from its first press to its removal, as text: every answer on the way
// and every record connect keeps then, with what is made anew each time (ids, times, a port, tokens)
// written as what it is. Two of them can be compared.
import assert from "node:assert/strict";

import { Effect, Exit } from "effect";
import type { Layer } from "effect";
import { CurrentInvocation } from "iii-effect";
import { onTestFinished } from "vitest";

import { findAccount, needsSignIn, services } from "../src/accounts.ts";
import type { OAuthService } from "../src/contracts.ts";
import {
  checkAccountsLive,
  listAccountsLive,
  removeAccountLive,
  signInLive,
} from "../src/functions.ts";
import { leaveOutServicesLive } from "../src/leave-out.ts";
import {
  addClientLive,
  updateClientLive,
} from "../src/oauth-client-functions.ts";
import { listClientsLive } from "../src/oauth-client-list.ts";
import { say } from "../src/said.ts";
import { listServicesLive } from "../src/services.ts";
import { signInTabLive } from "../src/sign-in-tab.ts";
import { SignIns } from "../src/sign-in.ts";
import { makeWorld, open, SCOPES } from "./harness.ts";
import type { World } from "./harness.ts";
import { startProvider } from "./provider.ts";

type Env = Layer.Success<World["layer"]>;

/** What is another one each time, as what it is. */
const MADE: readonly (readonly [RegExp, string])[] = [
  [/\d{4}-\d{2}-\d{2}T[\d:.]+Z/gu, "<time>"],
  [/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}/gu, "<uuid>"],
  [/127\.0\.0\.1(?::|%3A)\d+/gu, "<address>"],
  [/\b1\d{12}\b/gu, "<millis>"],
  [/(?:<uuid>|[\w-]{20,})(?=["&\\/]|$)/gu, "<made>"],
];
const linesOf = (json: string): readonly string[] => {
  let text = json;
  for (const [pattern, said] of MADE) {
    text = text.replaceAll(pattern, said);
  }
  return text.split("\n");
};

const by =
  (worker: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(effect, CurrentInvocation, {
      caller: { function: undefined, invocation: undefined, worker },
      functionId: "test::asks",
      invocationId: "test",
      recognised: Effect.succeed("recognised" as const),
      within: undefined,
    });

/** Google's services as `describe` has them, each with what it is asked for. */
export type Describe = (id: string, service: OAuthService) => OAuthService;

export const lifeOf = async (
  describe: Describe,
  /** What the person's presses name besides. */
  also: readonly string[] = [],
  made = makeWorld()
): Promise<readonly string[]> => {
  const provider = await startProvider();
  provider.person = { email: "ada@example.com", id: "u-1" };
  const member = (id: string, suite = "google"): OAuthService =>
    describe(id, {
      ...provider.service,
      auth: {
        ...provider.service.auth,
        authorization_params: {
          include_granted_scopes: "true",
          prompt: "select_account consent",
        },
        client: { type: "operator" },
        scopes: ["openid", `${id}.read`],
      },
      id,
      name: id,
      suite: { id: suite, name: suite },
    });
  const lines: string[] = [];
  const press = (input: Parameters<typeof signInTabLive.handler>[0]) =>
    Effect.gen(function* pressed() {
      const review = yield* signInTabLive.handler(input);
      assert.ok("confirm" in review);
      const started = yield* signInTabLive.handler({
        ...input,
        confirm: review.confirm,
      });
      assert.ok("url" in started);
      const signIns = yield* SignIns;
      const urls = [started.url];
      let done = yield* signIns.finish(provider.consent(started.url));
      while (done.next !== undefined) {
        urls.push(done.next.url);
        done = yield* signIns.finish(provider.consent(done.next.url));
      }
      return { done, review, urls };
    });
  /** Everything there is to see after a step. */
  const look = <A, E>(step: string, does: Effect.Effect<A, E, Env>) =>
    Effect.gen(function* looking() {
      const answer = yield* does.pipe(
        Effect.match({
          onFailure: (failure) => ({ failure }),
          onSuccess: (success) => ({ success }),
        })
      );
      const seen = {
        accounts: yield* listAccountsLive.handler({}).pipe(by("harness")),
        accountsOnPage: yield* listAccountsLive
          .handler({})
          .pipe(by("browser:console-1")),
        answer,
        clients: yield* listClientsLive.handler({}),
        services: yield* listServicesLive.handler({}).pipe(by("harness")),
        servicesOnPage: yield* listServicesLive
          .handler({})
          .pipe(by("browser:console-1")),
        // A scope that holds nothing is not named: what nobody chose leaves nothing behind.
        stored: SCOPES.map(
          (scope) => [scope, made.records(scope)] as const
        ).filter(([, records]) => records.length > 0),
      };
      lines.push(step, ...linesOf(JSON.stringify(seen, undefined, 1)));
    });
  const { close, run } = open(made);
  onTestFinished(close);
  const exit = await run(
    Effect.gen(function* life() {
      for (const service of [
        member("mail"),
        member("forms"),
        member("projects", "google-cloud"),
      ]) {
        yield* services.set(service.id, service);
      }
      const { client_ref: ref } = yield* addClientLive.handler({
        client_id: "the-app",
        name: "The app",
        secret: { pasted: "app-secret" },
        suite: "google",
      });
      yield* look(
        "the first press",
        press({ service: "mail", services: ["mail", "projects", ...also] })
      );
      yield* look(
        "one more service",
        press({
          account: "main",
          service: "mail",
          services: ["forms", ...also],
        })
      );
      yield* look(
        "the app renamed",
        updateClientLive.handler({
          client_ref: ref,
          name: "Work",
          suite: "google",
        })
      );
      yield* look("a link", signInLive.handler({ service: "mail" }));
      yield* look("a round of checks", checkAccountsLive.handler({}));
      yield* look(
        "ended",
        findAccount("google", "main").pipe(
          Effect.flatMap((record) =>
            needsSignIn(record, "Google", say("credentials.removed"))
          )
        )
      );
      yield* look(
        "signed in again",
        press({ account: "main", again: true, service: "mail" })
      );
      yield* look(
        "one taken out",
        leaveOutServicesLive.handler({
          account: "main",
          left_out: ["forms"],
          service: "google",
        })
      );
      yield* look(
        "removed",
        removeAccountLive.handler({ account: "main", service: "google" })
      );
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  lines.push(...linesOf(JSON.stringify(made.events, undefined, 1)));
  return lines;
};
