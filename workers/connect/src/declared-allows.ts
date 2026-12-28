// The Allow page for a declared copy kept only on the person's allow (deliver_on_allow): the same
// page, question and one-time answer as a delivery's (deliver-page.ts), for exactly one account of
// the suite (the default when the copy has one name) and the entry's one reader. Only the answer
// writes the copy, through the declared copy's own write (declared-copies.ts); it never names the
// secret. CONNECT_DELIVER_TO and the settings check of a delivery do not apply: whoever runs the
// engine named the reader, and the person allows it.
import { Effect, Option } from "effect";

import { calledOf, suiteName, suiteOf, unnamedIdentity } from "./accounts.ts";
import type { Service } from "./contracts.ts";
import { accountsFor, moveSiblings, writeReviewed } from "./declared-copies.ts";
import { onAllowFor, perAccountCopy } from "./declared-entries.ts";
import type { Handover } from "./declared-entries.ts";
import { nameFor } from "./declared-places.ts";
import { offer } from "./delivery-offers.ts";
import type { Offer } from "./delivery-offers.ts";
import { sameTarget } from "./delivery-rules.ts";
import type { Target } from "./delivery-rules.ts";
import * as pages from "./pages.ts";
import { reviewStamp, scopesForReview } from "./review-scopes.ts";

/** The account a copy on allow may be allowed for now: one the copy is for, signed in on the page. */
const allowable = Effect.fn("connect.allowable")(function* allowable(
  service: Service,
  handover: Handover,
  account: string | undefined
) {
  const records = yield* accountsFor(service, handover);
  const record = records.find((each) => each.account === account);
  if (record === undefined) {
    return {
      why: perAccountCopy(handover)
        ? `There is no ${suiteName(service)} account of that name to allow.`
        : `Only the default ${suiteName(service)} account is handed over. Make it the default on the Connections page first.`,
    } as const;
  }
  const accountId = record.account_id;
  if (
    record.status !== "connected" ||
    record.begun_on_page !== true ||
    accountId === undefined
  ) {
    return {
      why: `Sign this ${suiteName(service)} account in on the Connections page first.`,
    } as const;
  }
  const scopes = yield* scopesForReview(service, record);
  if (Option.isNone(scopes)) {
    return {
      why: "Connect could not check all the permissions granted to this account. Choose Sign in again in the account's menu on the Connections page, then review it again.",
    } as const;
  }
  const stamp = yield* reviewStamp(service, record, scopes.value);
  if (stamp === undefined) {
    return {
      why: "This key is no longer available for this account. Choose Sign in again in its menu on the Connections page, then review it again.",
    } as const;
  }
  return {
    accountId,
    record,
    scopes: scopes.value,
    stamp,
  };
});

/** What the copy hands over for an account: its name, the suite, and the one reader. */
const targetOf = Effect.fnUntraced(function* targetOf(
  service: Service,
  handover: Handover,
  account: string
) {
  return {
    account,
    secret: yield* nameFor(service, handover, account),
    suite: suiteOf(service),
    worker: handover.readers[0] ?? "",
  } satisfies Target;
});

/** The question for a declared copy kept on allow, for one account; or the page saying why not. */
export const askOnAllow = Effect.fn("connect.askOnAllow")(function* askOnAllow(
  base: string,
  service: Service,
  account: string | undefined,
  login: string
) {
  const declared = yield* onAllowFor(service.id);
  if (declared === undefined) {
    return pages.failedPage(
      404,
      "That service hands nothing to another worker."
    );
  }
  const found = yield* allowable(service, declared.handover, account).pipe(
    Effect.catchTag("ServiceUnavailable", () =>
      Effect.succeed({
        unavailable:
          "Connect cannot check this account right now. Try again later.",
      })
    )
  );
  if ("unavailable" in found) {
    return pages.failedPage(503, found.unavailable);
  }
  if ("why" in found) {
    return pages.failedPage(400, found.why);
  }
  const { accountId, record } = found;
  const target = yield* targetOf(service, declared.handover, record.account);
  const token = yield* offer(service.id, target, [], login, {
    on_allow: {
      account_id: accountId,
      identity: record.identity.id,
      template: declared.handover.secret,
      scopes: found.stamp,
    },
  });
  return pages.deliverPage(base, {
    account: calledOf(record),
    bindings: [],
    identity: unnamedIdentity(record)
      ? "identity unknown"
      : record.identity.name,
    name: suiteName(service),
    offer: token,
    scopes: found.scopes,
    worker: target.worker,
  });
});

/** Only the exact account, identity, reader and declaration shown on the page may be allowed. */
export const confirmOnAllow = Effect.fn("connect.confirmOnAllow")(
  function* confirmOnAllow(service: Service, asked: Offer) {
    const { on_allow: shown, target } = asked;
    const declared = yield* onAllowFor(service.id);
    const changed = Option.some(
      `${suiteName(service)} asks for something else now. Look at it again before allowing it.`
    );
    if (declared === undefined || shown === undefined) {
      return changed;
    }
    const { handover } = declared;
    if (
      shown.template !== handover.secret ||
      !sameTarget(target, yield* targetOf(service, handover, target.account))
    ) {
      return changed;
    }
    const found = yield* allowable(service, handover, target.account);
    if ("why" in found) {
      return Option.some(found.why);
    }
    const { accountId, record } = found;
    if (
      accountId !== shown.account_id ||
      record.identity.id !== shown.identity
    ) {
      return Option.some(
        `This ${suiteName(service)} account was signed in again as someone else, or made again, since it was shown. Look at it again before allowing it.`
      );
    }
    if (shown.scopes !== found.stamp) {
      return changed;
    }
    const put = yield* writeReviewed(service, handover, record, shown);
    if (put === "written" || put === "same") {
      yield* moveSiblings(suiteOf(service));
      yield* Effect.logInfo(`declared copy allowed: ${service.id}`);
      return Option.none<string>();
    }
    if (put === "changed") {
      return changed;
    }
    return Option.some(
      put === "kept_elsewhere"
        ? "A key for this is already kept on this server, so nothing was handed over."
        : "connect could not keep the copy. Try again."
    );
  }
);
