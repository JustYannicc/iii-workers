// The page's own listener, on a Unix socket behind Tailscale Serve. There is no engine function for a
// decision: nothing that calls functions (an agent, a worker, a page in the console) can say yes.
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";

import { Clock, Deferred, Effect, Option, Schema } from "effect";
import { withLogger } from "evlog/effect";
import { EvlogLogger } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import {
  alwaysAnother,
  alwaysEnded,
  alwaysNotEnded,
  alwaysWasOver,
} from "./always-page.ts";
import { alwaysId, alwaysNow, grantedNow } from "./always.ts";
import { HEADERS } from "./document.ts";
import type { Page } from "./document.ts";
import {
  decide,
  decisionOn,
  endAlways,
  heldCalls,
  heldNamed,
  isSameRequest,
} from "./gate.ts";
import type { Answer, Found, HeldCall } from "./gate.ts";
import * as pages from "./page.ts";
import { ALWAYS_PATH, DECIDE_PATH, heldId } from "./place.ts";
import type { Place } from "./place.ts";
import { formOf, isPerson, ownAddresses, postedHere } from "./request.ts";
import { shownOf } from "./shown.ts";
import { listen } from "./socket.ts";
import { Tickets } from "./tickets.ts";

const HELD_PATH = new RegExp(`^${DECIDE_PATH}/(?<id>[\\da-f]{32})$`, "u");

const send = (response: ServerResponse, { html, status }: Page) => {
  if (!response.headersSent && !response.destroyed) {
    response.writeHead(status, HEADERS).end(html);
  }
};

/** A page of one held call, with a token of its own for the one answer to exactly this. */
const present = ({ held, mayAlways: offered }: Found, tickets: Tickets) =>
  Effect.gen(function* presentHeld() {
    const shown = shownOf(held);
    const mayAllow = shown.blocked.length === 0;
    const mayAlways = mayAllow && offered;
    const token = tickets.issue(
      { held, mayAllow, mayAlways },
      yield* Clock.currentTimeMillis
    );
    (yield* EvlogLogger).set({
      decide: { blocked: shown.blocked, function: held.function_id },
    });
    return pages.heldPage(held, shown, { mayAlways, token });
  });

const show = (id: string, place: Place, tickets: Tickets) =>
  Effect.gen(function* showHeld() {
    const held = yield* heldNamed(place.key, id);
    return Option.isNone(held)
      ? pages.gone
      : yield* present(held.value, tickets);
  });

/**
 * Sends an answer only while the call asks exactly what the page showed. The gate itself holds an
 * Allow to that; a Deny it would take for whatever waits now.
 */
const settle = (held: HeldCall, decision: Answer, place: Place) =>
  Effect.gen(function* settleShown() {
    const id = heldId(held.session_id, held.function_call_id);
    const now = yield* heldNamed(place.key, id);
    if (Option.isSome(now) && !isSameRequest(held, now.value.held)) {
      (yield* EvlogLogger).set({
        decide: { decision, function: held.function_id, outcome: "changed" },
      });
      return pages.heldPage(now.value.held, shownOf(now.value.held));
    }
    const told = yield* decide(place.key, decisionOn(held, decision)).pipe(
      Effect.catchCause(() =>
        Effect.succeed({ always: false, outcome: "unknown" as const })
      )
    );
    (yield* EvlogLogger).set({
      decide: { decision, function: held.function_id, ...told },
    });
    return pages.outcomePage(decision, told);
  }).pipe(
    // Only the reading above can fail, so nothing was sent.
    Effect.catchCause(() => Effect.succeed(pages.notSent))
  );

const isAnswer = Schema.is(Schema.Literals(["allow", "always", "deny"]));

const answer = (request: IncomingMessage, place: Place, tickets: Tickets) =>
  Effect.gen(function* takeAnswer() {
    if (!postedHere(request, place.origin)) {
      return pages.notFromHere;
    }
    const form = yield* Effect.promise(async () => await formOf(request));
    const decision = form?.get("decision");
    if (form === undefined || !isAnswer(decision)) {
      return pages.notFromHere;
    }
    const showing = tickets.shownAs(
      form.get("token") ?? "",
      yield* Clock.currentTimeMillis
    );
    if (showing === undefined) {
      return pages.usedUp;
    }
    if (showing.answered !== undefined) {
      return yield* Deferred.await(showing.answered);
    }
    if (
      (decision === "allow" && !showing.mayAllow) ||
      (decision === "always" && !showing.mayAlways)
    ) {
      return pages.notFromHere;
    }
    // Nothing between the check above and this line gives way to another post.
    const answered = Deferred.makeUnsafe<Page>();
    showing.answered = answered;
    const told = yield* settle(showing.held, decision, place);
    yield* Deferred.succeed(answered, told);
    return told;
  });

/**
 * Ends one approval for the rest of a chat. Its form carries no token: posted by this page or not at
 * all, and a second tap changes nothing.
 */
const takeBack = (request: IncomingMessage, place: Place) =>
  Effect.gen(function* takeAlwaysBack() {
    if (!postedHere(request, place.origin)) {
      return pages.notFromHere;
    }
    const form = yield* Effect.promise(async () => await formOf(request));
    const id = form?.get("always") ?? "";
    if (id === "") {
      return pages.notFromHere;
    }
    const granted = yield* Effect.option(grantedNow);
    if (Option.isNone(granted)) {
      return alwaysNotEnded;
    }
    const found = granted.value.find((each) => alwaysId(each) === id);
    if (found === undefined) {
      return alwaysWasOver;
    }
    const { function_id, namespace, session_id } = found;
    const ended = yield* endAlways(place.key, {
      function_id,
      session_id,
      ...(namespace !== undefined && { namespace }),
    });
    (yield* EvlogLogger).set({
      decide: { ended, function: function_id, taken_back: true },
    });
    if (!ended) {
      return alwaysNotEnded;
    }
    const left = yield* Effect.option(grantedNow);
    if (Option.isNone(left)) {
      return alwaysNotEnded;
    }
    return left.value.some(
      (each) =>
        each.session_id === session_id && each.function_id === function_id
    )
      ? alwaysAnother(function_id)
      : alwaysEnded(function_id);
  });

const list = Effect.gen(function* listAll() {
  const [held, granted] = yield* Effect.all(
    [Effect.option(heldCalls), Effect.option(alwaysNow)],
    { concurrency: 2 }
  );
  if (Option.isNone(held) && Option.isNone(granted)) {
    return pages.unavailable;
  }
  return pages.listPage(
    Option.getOrUndefined(held),
    Option.getOrUndefined(granted),
    yield* Clock.currentTimeMillis
  );
});

const route = (request: IncomingMessage, place: Place, tickets: Tickets) => {
  const path = request.url ?? "";
  if (request.method === "POST" && path === DECIDE_PATH) {
    return answer(request, place, tickets);
  }
  if (request.method === "GET" && path === DECIDE_PATH) {
    return list;
  }
  if (request.method === "POST" && path === ALWAYS_PATH) {
    return takeBack(request, place);
  }
  const id = HELD_PATH.exec(path)?.groups?.id;
  return request.method === "GET" && id !== undefined
    ? show(id, place, tickets)
    : Effect.succeed(pages.missing);
};

export const makeListener = (place: Place, own = ownAddresses) =>
  Effect.gen(function* makeDecisionListener() {
    const run = Effect.runForkWith(yield* Effect.context<IIIWorker>());
    const tickets = new Tickets();
    return createServer(
      { maxHeaderSize: 16_384, requestTimeout: 30_000 },
      (request, response) => {
        if (!isPerson(request, place, own())) {
          send(response, pages.notYours);
          return;
        }
        // An answer runs to its end even when the phone goes away.
        run(
          route(request, place, tickets).pipe(
            withLogger("inbox.decide"),
            Effect.catchCause(() => Effect.succeed(pages.unavailable)),
            Effect.flatMap((page) =>
              Effect.sync(() => {
                send(response, page);
              })
            )
          )
        );
      }
    );
  });

export const decisionListener = (place: Place) =>
  Effect.gen(function* serveDecisions() {
    yield* listen(yield* makeListener(place), place.socket);
  });
