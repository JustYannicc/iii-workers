// One account and one host, for a caller that has already decided on both: found by the account's
// own id, sent to the host it named or not at all, and never redirected. A name is never used to
// find it, so a rename, or another account that takes the name, cannot change where a request goes.
import { Effect, Option, Result } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { findAccountById, suiteOf } from "./accounts.ts";
import { sendAs } from "./api.ts";
import {
  ExactAccountRefused,
  getAccountById,
  isCenter,
  requestExact,
  signsIn,
} from "./contracts.ts";
import type { ExactAccount, Service } from "./contracts.ts";
import { requestRefused } from "./failures.ts";
import { saidBlanked } from "./file-answers.ts";
import { beginObservation, observeAnswer } from "./limits.ts";
import { shownTemplate } from "./path-template.ts";
import { wrongDoor } from "./secret-answers.ts";
import { serviceForRequest, whyNotSent } from "./service-for-request.ts";
import { atSite } from "./sites.ts";
import { accountByIdForRead } from "./steps-accounts.ts";
import { withAgentsWay } from "./token-use.ts";

const refuse = Effect.fnUntraced(function* refuse(why: string) {
  const log = yield* EvlogLogger;
  log.set({ connect: { refused: why } });
  return yield* new ExactAccountRefused();
});

/**
 * Whether connect can hold a request of this service to one account and one address. Not a key's:
 * nothing kept with a key says whose it is. Not an AWS Identity Center sign-in's, whose account is
 * the portal and not the person. Not a service's that lists its own addresses. Nor a path whose
 * answer connect keeps a part of under the account's name.
 */
export const holds = (service: Service, path: string) =>
  signsIn(service) &&
  !isCenter(service) &&
  service.api.discovered === undefined &&
  !(service.api.captures ?? []).some((capture) => capture.path === path);

/**
 * The account with this id and the service at its own address, when connect can hold a request to
 * both and that address is on this host; otherwise why not, as one word.
 */
export const heldTo = Effect.fnUntraced(function* heldTo(
  found: Service,
  path: string,
  account: Pick<ExactAccount, "account_id" | "host">
) {
  if (!holds(found, path)) {
    return Result.fail("not_exact");
  }
  const kept = yield* findAccountById(suiteOf(found), account.account_id);
  if (Option.isNone(kept)) {
    return Result.fail("account");
  }
  const record = kept.value;
  const service = atSite(found, record.site, record.region);
  return new URL(service.api.base_url).host === account.host
    ? Result.succeed({ record, service })
    : Result.fail("host");
});

/**
 * The account is read by its id here, and again with its sign-in before each try, a renewed one's
 * included (credentials.ts). The wide event has the service, the path's template and one word for a
 * refusal, never the account, the host or a value.
 */
export const requestExactLive = implement(requestExact, (input) =>
  Effect.gen(function* requestExactHandler() {
    const log = yield* EvlogLogger;
    log.set({ connect: { exact: true, service: input.service } });
    if (input.params !== undefined) {
      log.set({ connect: { path: shownTemplate(input.path) } });
    }
    const { account, ...rest } = input;
    const asked = { ...rest, method: "GET" } as const;
    const found = yield* serviceForRequest(input.service, false);
    const wrong = whyNotSent(found, asked) ?? wrongDoor(found, asked, false);
    if (wrong !== undefined) {
      return yield* requestRefused(wrong);
    }
    const held = yield* heldTo(found, input.path, account);
    if (Result.isFailure(held)) {
      return yield* refuse(held.failure);
    }
    const { service } = held.success;
    const record = yield* beginObservation(held.success.record);
    const response = yield* sendAs(
      service,
      record,
      asked,
      undefined,
      [],
      false,
      "request",
      true
    ).pipe(
      // It names the account and links to its sign-in, which this caller is not told.
      Effect.catchTag("SignInRequired", () => refuse("sign_in"))
    );
    if (response.status >= 300 && response.status < 400) {
      return yield* refuse("redirect");
    }
    yield* observeAnswer(record, service.id, response);
    log.set({ connect: { status: response.status } });
    return {
      ...saidBlanked(response),
      body: response.body,
      content_type: response.content_type,
      headers: response.headers,
      status: response.status,
    };
  })
);

export const getAccountByIdLive = implement(getAccountById, (input) =>
  Effect.gen(function* getAccountByIdHandler() {
    const log = yield* EvlogLogger;
    log.set({ connect: { exact: true, service: input.service } });
    return yield* withAgentsWay(
      yield* accountByIdForRead(input.service, input.account_id)
    );
  })
);
