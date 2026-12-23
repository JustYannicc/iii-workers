// A sign-in the person approves with a code, started on the service's own row on Connections: AWS's,
// Plex's, Amazon's and GitHub's. The row shows the code and opens the provider's page; no page of connect's.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { findService } from "./accounts.ts";
import { AmazonSignIns } from "./amazon-sign-in.ts";
import { Attempts } from "./attempts.ts";
import { listedConsole } from "./consoles.ts";
import {
  codeSignIn,
  isAmazon,
  isCenter,
  isGitHubCli,
  isPin,
} from "./contracts.ts";
import type {
  AmazonService,
  GitHubCliService,
  PinService,
  Service,
} from "./contracts.ts";
import { accountToSignIn, startCenter } from "./device-start.ts";
import { signInFailed } from "./failures.ts";
import { GitHubSignIns } from "./github-sign-in.ts";
import { Operator } from "./operator.ts";
import { PinSignIns } from "./pin-sign-in.ts";
import { nameOf, say, suiteNameOf } from "./said.ts";

type Input = typeof codeSignIn.input.Type;

const startPin = Effect.fnUntraced(function* startPin(
  service: PinService,
  input: Input
) {
  const { account, named, renew } = yield* accountToSignIn(service, input);
  const signIns = yield* PinSignIns;
  const attempt = yield* signIns.begin(service, account, named, renew, true);
  const state = yield* signIns.state(attempt);
  if (state?._tag !== "Waiting") {
    return yield* signInFailed(
      "expired",
      say("pin-sign-in.expired", { suite: suiteNameOf(service) })
    );
  }
  const { code, link } = state;
  return { account, attempt, code, link, use: "if_asked" as const };
});

const startAmazon = Effect.fnUntraced(function* startAmazon(
  service: AmazonService,
  input: Input
) {
  const { account, named, renew } = yield* accountToSignIn(service, input);
  const signIns = yield* AmazonSignIns;
  const attempt = yield* signIns.begin(service, account, named, renew);
  const state = yield* signIns.state(attempt);
  if (state?._tag !== "Waiting") {
    return yield* signInFailed(
      "expired",
      say("amazon-sign-in.expired", { service: nameOf(service) })
    );
  }
  const { code, link } = state;
  return { account, attempt, code, link, use: "enter" as const };
});

const startGitHub = Effect.fnUntraced(function* startGitHub(
  service: GitHubCliService,
  input: Input
) {
  const { account, named, renew } = yield* accountToSignIn(service, input);
  const begun = yield* (yield* GitHubSignIns).begin(
    service,
    account,
    named,
    renew
  );
  return { account, ...begun, use: "enter" as const };
});

const startByCode = (service: Service, input: Input) => {
  if (isGitHubCli(service)) {
    return startGitHub(service, input);
  }
  if (isPin(service)) {
    return startPin(service, input);
  }
  if (isAmazon(service)) {
    return startAmazon(service, input);
  }
  return isCenter(service)
    ? startCenter(service, input).pipe(
        Effect.map(({ account, attempt, code, link }) => ({
          account,
          attempt,
          code,
          link,
          use: "check" as const,
        }))
      )
    : signInFailed(
        "not_set_up",
        say("pin-sign-in.not-pin", { service: nameOf(service) })
      );
};

export const codeSignInLive = implement(codeSignIn, (input) =>
  Effect.gen(function* codeSignInHandler() {
    const service = yield* findService(input.service);
    (yield* EvlogLogger).set({ connect: { service: service.id } });
    const started = yield* startByCode(service, input);
    yield* (yield* Attempts).onRow(
      started.attempt,
      listedConsole((yield* Operator).consoles, input.console)
    );
    return started;
  })
);
