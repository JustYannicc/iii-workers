// Where a person allows a stock worker to read a service's sign-in. A service only proposes it.
// GET shows whose sign-in goes where, and which settings already read that name, and asks; the
// answer is a POST carrying a one-time token bound to exactly that question.
//
// Only a person the operator named may ask or answer: the request must carry a Tailscale login
// in CONNECT_ALLOW_LOGINS. `tailscale serve` sets that header for the published page from the
// calling device and strips one a caller sent, which holds only while the http worker is reached
// through it alone. Called as functions by anything but the http worker, the pages refuse
// (page-caller.ts); while the http worker also answers at one of this machine's own addresses,
// or iii's web worker can fetch it, they refuse too (self-fetch.ts). A worker on the engine's own
// machine can still send the http worker a request with any header itself: it stays as trusted
// as the user running the engine until the engine's port knows who is calling. That boundary is
// the engine's (deliver.ts).
//
// The page's links and its form are on connect's tailnet address when tailnet_url is one, else at
// public_url (allowPlace), and the answer is taken only with that address as its Origin. A declared
// copy kept only on the person's allow (deliver_on_allow) is asked and answered here too
// (declared-allows.ts); every other declared id is refused.
import { Effect, Option, Struct } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  accountAt,
  calledOf,
  findService,
  namedAccount,
  suiteOf,
} from "./accounts.ts";
import { allowedLogin, loginUntrusted } from "./allowed-person.ts";
import { deliverAllowPage, deliverPage } from "./contracts.ts";
import { askOnAllow, confirmOnAllow } from "./declared-allows.ts";
import { onAllowFor } from "./declared-entries.ts";
import { confirmDelivery, declaredHere } from "./deliver.ts";
import { askedOf, offer, takeOffer } from "./delivery-offers.ts";
import { checkDelivery, proposalOf } from "./delivery-rules.ts";
import { postedHere } from "./own-form.ts";
import { notThroughHttp } from "./page-caller.ts";
import * as pages from "./pages.ts";
import { allowPlace } from "./place.ts";
import { liveServices } from "./service-owners.ts";

/** The page to answer instead while iii's web worker can fetch this engine's own address. */
const whileSelfFetching = Effect.gen(function* whileSelfFetching() {
  const refusal = yield* loginUntrusted;
  if (Option.isNone(refusal)) {
    return Option.none<pages.PageResponse>();
  }
  const { code, reason } = refusal.value;
  return Option.some(
    pages.failedPage(
      503,
      `Handing sign-ins to other workers is off (${code}). ${reason}`
    )
  );
});

const notYours = () =>
  pages.failedPage(
    403,
    "Only whoever runs this engine can hand a sign-in to another worker, from their own device on the tailnet."
  );

export const deliverPageLive = implement(
  deliverPage,
  ({ headers, query_params: query }) =>
    Effect.gen(function* deliverPageHandler() {
      // Only through the http worker: called as a plain function, the headers mean nothing.
      const refused = yield* notThroughHttp;
      if (Option.isSome(refused)) {
        return refused.value;
      }
      const log = yield* EvlogLogger;
      const { base, onTailnet } = yield* allowPlace;
      const login = yield* allowedLogin(headers);
      if (Option.isNone(login)) {
        return notYours();
      }
      // Checked only for someone allowed on the page, so a stranger's request starts no check.
      const off = yield* whileSelfFetching;
      if (Option.isSome(off)) {
        return off.value;
      }
      const found = yield* findService(query.service ?? "").pipe(Effect.option);
      // By its stored name from here on, which is what is allowed.
      const named =
        Option.isNone(found) || query.account === undefined
          ? Option.none()
          : yield* namedAccount(suiteOf(found.value), query.account);
      const account = Option.isSome(named)
        ? named.value.account
        : query.account;
      // A declared copy kept only on the person's allow is asked here, for one account.
      if (
        Option.isSome(found) &&
        (yield* onAllowFor(found.value.id)) !== undefined
      ) {
        if (!onTailnet) {
          return notYours();
        }
        log.set({ connect: { deliver: "on_allow", service: found.value.id } });
        return yield* askOnAllow(base, found.value, account, login.value);
      }
      const proposal = Option.isNone(found)
        ? Option.none()
        : yield* proposalOf(found.value, account);
      // Nothing is offered that the Allow would refuse: the same test as its confirm.
      const declared = Option.isNone(found)
        ? Option.none()
        : yield* declaredHere(found.value);
      // A declared id says why in the confirm's own words, a delivery of it running or not.
      if (Option.isSome(declared)) {
        return pages.failedPage(404, declared.value);
      }
      if (Option.isNone(found) || Option.isNone(proposal)) {
        return pages.failedPage(
          404,
          "That service hands nothing to another worker."
        );
      }
      const service = found.value;
      const target = proposal.value;
      if ((yield* liveServices([service])).length === 0) {
        return pages.failedPage(404, "No worker serves that service now.");
      }
      log.set({ connect: { deliver: target.worker, service: service.id } });
      const checked = yield* checkDelivery(service.id, target);
      if (Option.isSome(checked.why)) {
        return pages.failedPage(400, checked.why.value);
      }
      const record = yield* accountAt(target.suite, target.account).pipe(
        Effect.option
      );
      if (Option.isNone(record)) {
        return pages.failedPage(400, `Connect ${target.suiteName} first.`);
      }
      const token = yield* offer(
        service.id,
        target,
        checked.bindings,
        login.value,
        Struct.pick(record.value, ["account_id"])
      );
      return pages.deliverPage(base, {
        account: calledOf(record.value),
        bindings: checked.bindings,
        identity: record.value.identity.name,
        name: target.suiteName,
        offer: token,
        scopes: record.value.scopes,
        secret: target.secret,
        worker: target.worker,
      });
    })
);

const allowWith = (
  base: string,
  headers: Readonly<Record<string, string>>,
  token: string
) =>
  Effect.gen(function* allowAnswer() {
    // Only this page's own form, posted from the delivery page’s address: its Origin, exactly.
    if (!postedHere({ headers, method: "POST" }, base)) {
      return pages.failedPage(
        403,
        "Use the Allow button on the delivery page."
      );
    }
    const login = yield* allowedLogin(headers);
    if (Option.isNone(login)) {
      return notYours();
    }
    // Asked of someone else: theirs to answer, left as it is.
    const whose = yield* askedOf(token);
    if (Option.isSome(whose) && whose.value !== login.value) {
      return notYours();
    }
    const asked = yield* takeOffer(token, login.value);
    if (Option.isNone(asked)) {
      return pages.failedPage(
        400,
        "That request was already answered or has expired. Open the delivery link again."
      );
    }
    const { bindings, service: id, target } = asked.value;
    const found = yield* findService(id).pipe(Effect.option);
    if (Option.isNone(found)) {
      return pages.failedPage(404, "That service is not here any more.");
    }
    if (asked.value.on_allow !== undefined) {
      if (!(yield* allowPlace).onTailnet) {
        return notYours();
      }
      const refused = yield* confirmOnAllow(found.value, asked.value);
      return Option.isNone(refused)
        ? pages.donePage(
            `${target.worker} can use it`,
            `${target.worker} reads its copy, and connect keeps it current. It is taken back if the account is removed or signed in as someone else.`
          )
        : pages.failedPage(400, refused.value);
    }
    const { account_id: shownAccount } = asked.value;
    // Asked before connect kept whose account the page showed.
    if (shownAccount === undefined) {
      return pages.failedPage(
        400,
        "Nothing was handed over: this page is from before an update. Open the delivery link again, and allow it there."
      );
    }
    const why = yield* confirmDelivery(
      found.value,
      target,
      bindings,
      shownAccount
    ).pipe(
      Effect.catchTag("RequestRefused", ({ reason }) =>
        Effect.succeed(Option.some(reason))
      )
    );
    return Option.isNone(why)
      ? pages.donePage(
          `${target.worker} can use it`,
          `${target.worker} reads it as secret://${target.secret}, and connect keeps it current.`
        )
      : pages.failedPage(400, why.value);
  });

const notHandedOver = (reason: string) =>
  pages.failedPage(503, `It could not be handed over: ${reason}`);

export const deliverAllowPageLive = implement(
  deliverAllowPage,
  ({ headers, query_params: query }) =>
    Effect.gen(function* deliverAllowHandler() {
      // Only through the http worker: called as a plain function, the headers mean nothing.
      const refused = yield* notThroughHttp;
      if (Option.isSome(refused)) {
        return refused.value;
      }
      const { base } = yield* allowPlace;
      if (Option.isNone(yield* allowedLogin(headers))) {
        return notYours();
      }
      const off = yield* whileSelfFetching;
      if (Option.isSome(off)) {
        return off.value;
      }
      return yield* allowWith(base, headers, query.offer ?? "").pipe(
        Effect.catch((error) => Effect.succeed(notHandedOver(error.message)))
      );
    })
);
