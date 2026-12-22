// The page's own listener, on a Unix socket behind Tailscale Serve. There is no engine function for a
// decision: nothing that calls functions (an agent, a worker, a page in the console) can say yes.
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";

import { Clock, Deferred, Effect, Option } from "effect";
import { withLogger } from "evlog/effect";
import { EvlogLogger } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { decide, decisionOn, heldCalls, heldNamed } from "./gate.ts";
import * as pages from "./page.ts";
import type { Page } from "./page.ts";
import { DECIDE_PATH } from "./place.ts";
import type { Place } from "./place.ts";
import { formOf, isPerson, ownAddresses, postedHere } from "./request.ts";
import { shownOf } from "./shown.ts";
import { listen } from "./socket.ts";
import { Tickets } from "./tickets.ts";

const HELD_PATH = new RegExp(`^${DECIDE_PATH}/(?<id>[\\da-f]{32})$`, "u");

const send = (response: ServerResponse, { html, status }: Page) => {
  if (!response.headersSent && !response.destroyed) {
    response.writeHead(status, pages.HEADERS).end(html);
  }
};

const show = (id: string, place: Place, tickets: Tickets) =>
  Effect.gen(function* showHeld() {
    const held = yield* heldNamed(place.key, id);
    if (Option.isNone(held)) {
      return pages.gone;
    }
    const shown = shownOf(held.value);
    const mayAllow = shown.blocked.length === 0;
    const token = tickets.issue(
      { held: held.value, mayAllow },
      yield* Clock.currentTimeMillis
    );
    (yield* EvlogLogger).set({
      decide: { blocked: shown.blocked, function: held.value.function_id },
    });
    return pages.heldPage(held.value, shown, token);
  });

const answer = (request: IncomingMessage, place: Place, tickets: Tickets) =>
  Effect.gen(function* takeAnswer() {
    if (!postedHere(request, place.origin)) {
      return pages.notFromHere;
    }
    const form = yield* Effect.promise(async () => await formOf(request));
    const decision = form?.get("decision");
    if (form === undefined || (decision !== "allow" && decision !== "deny")) {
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
    if (decision === "allow" && !showing.mayAllow) {
      return pages.notFromHere;
    }
    // Nothing between the check above and this line gives way to another post.
    const answered = Deferred.makeUnsafe<Page>();
    showing.answered = answered;
    const outcome = yield* decide(
      place.key,
      decisionOn(showing.held, decision)
    ).pipe(Effect.catchCause(() => Effect.succeed("unknown" as const)));
    (yield* EvlogLogger).set({
      decide: { decision, function: showing.held.function_id, outcome },
    });
    const told = pages.outcomePage(decision, outcome);
    yield* Deferred.succeed(answered, told);
    return told;
  });

const route = (request: IncomingMessage, place: Place, tickets: Tickets) => {
  const path = request.url ?? "";
  if (request.method === "POST" && path === DECIDE_PATH) {
    return answer(request, place, tickets);
  }
  if (request.method === "GET" && path === DECIDE_PATH) {
    return heldCalls.pipe(Effect.map(pages.listPage));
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
