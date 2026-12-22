// One account and one host, for a caller that has already decided on both: found by the account's
// own id, sent to the host it named or not at all, and never redirected. A name is never used to
// find it, so a rename, or another account that takes the name, cannot change where a request goes.
import { Effect, Option } from "effect";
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
import type { Service } from "./contracts.ts";
import { requestRefused } from "./failures.ts";
import { observeAnswer } from "./limits.ts";
import { shownTemplate } from "./path-template.ts";
import { wrongDoor } from "./secret-answers.ts";
import { serviceForRequest, whyNotSent } from "./service-for-request.ts";
import { atSite } from "./sites.ts";
import { accountByIdForRead } from "./steps-accounts.ts";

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
    if (!holds(found, input.path)) {
      return yield* refuse("not_exact");
    }
    const { account_id: accountId, host } = account;
    const kept = yield* findAccountById(suiteOf(found), accountId);
    if (Option.isNone(kept)) {
      return yield* refuse("account");
    }
    const record = kept.value;
    const service = atSite(found, record.site, record.region);
    if (new URL(service.api.base_url).host !== host) {
      return yield* refuse("host");
    }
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
    yield* observeAnswer(record, service.id, response, false);
    log.set({ connect: { status: response.status } });
    return {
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
    return yield* accountByIdForRead(input.service, input.account_id);
  })
);
