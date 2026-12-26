// The page's own listener, on a Unix socket behind the server that ends HTTPS. There is no engine function for a
// decision: nothing that calls functions (an agent, a worker, a page in the console) can say yes.
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";

import { Clock, Deferred, Effect, Option, Schema } from "effect";
import { withLogger } from "evlog/effect";
import { EvlogLogger } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { endOldForever } from "./always-end.ts";
import {
  alwaysAnother,
  alwaysEnded,
  alwaysNotEnded,
  alwaysWasOver,
} from "./always-page.ts";
import { alwaysId, alwaysNow, grantedNow } from "./always.ts";
import { deviceSection } from "./device-page.ts";
import { HEADERS } from "./document.ts";
import type { Page } from "./document.ts";
import { endedPage, lostSection } from "./ended.ts";
import {
  decide,
  decisionOn,
  endAlways,
  heldCalls,
  heldNamed,
  isOutside,
  isSameRequest,
} from "./gate.ts";
import type { Answer, Found, HeldCall } from "./gate.ts";
import { remember } from "./links.ts";
import * as pages from "./page.ts";
import { askToSign, challengeOf } from "./passkey-check.ts";
import { namesIn } from "./passkeys.ts";
import {
  ALWAYS_PATH,
  DECIDE_PATH,
  DEVICE_PATH,
  heldId,
  REGISTER_PATH,
  SIGN_IN_PATH,
} from "./place.ts";
import type { Place } from "./place.ts";
import { formOf, isForPage, postedHere } from "./request.ts";
import { SecondDevice } from "./second-device.ts";
import { Sessions } from "./sessions.ts";
import { shownOf } from "./shown.ts";
import { linkPage } from "./sign-in-page.ts";
import { SignIn } from "./sign-in.ts";
import { listen } from "./socket.ts";
import { Tickets } from "./tickets.ts";
import { waitingIn } from "./waiting-device.ts";

const HELD_PATH = new RegExp(`^${DECIDE_PATH}/(?<id>[\\da-f]{32})$`, "u");

const send = (response: ServerResponse, { headers, html, status }: Page) => {
  if (!response.headersSent && !response.destroyed) {
    response.writeHead(status, { ...HEADERS, ...headers }).end(html);
  }
};

/** What every request goes by. */
interface Desk {
  readonly place: Place;
  readonly secondDevice: SecondDevice;
  readonly sessions: Sessions;
  readonly signIn: SignIn;
  readonly tickets: Tickets;
}

/** A page of one held call, with a token of its own for the one answer to exactly this. */
const present = (
  { held, mayAlways: offered }: Found,
  { place, tickets }: Desk
) =>
  Effect.gen(function* presentHeld() {
    const shown = shownOf(held);
    const mayAllow = shown.blocked.length === 0;
    // Whoever asks from outside has no chat an approval could be for.
    const mayAlways = mayAllow && offered && !isOutside(held);
    const now = yield* Clock.currentTimeMillis;
    const token = tickets.issue({ held, mayAllow, mayAlways }, now);
    (yield* EvlogLogger).set({
      decide: { blocked: shown.blocked, function: held.function_id },
    });
    const ask = (wanted: "allow" | "always") =>
      askToSign(place, challengeOf(token, held, wanted)).pipe(
        Effect.map((get) => ({ get }))
      );
    return pages.heldPage(held, shown, now, {
      token,
      ...(mayAllow && { allow: yield* ask("allow") }),
      ...(mayAlways && { always: yield* ask("always") }),
    });
  });

const show = (id: string, desk: Desk) =>
  Effect.gen(function* showHeld() {
    const { place } = desk;
    const found = yield* heldNamed(place.key, id);
    if (Option.isNone(found)) {
      return yield* endedPage(id, place);
    }
    yield* remember(place.folder, [found.value.held]);
    return yield* present(found.value, desk);
  }).pipe(
    Effect.catchTag("NotReadable", () => Effect.succeed(pages.notReadable))
  );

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
      return pages.heldPage(
        now.value.held,
        shownOf(now.value.held),
        yield* Clock.currentTimeMillis
      );
    }
    const told = yield* decide(place.key, decisionOn(held, decision)).pipe(
      Effect.catchCause(() =>
        Effect.succeed({ always: false, outcome: "unknown" as const })
      )
    );
    (yield* EvlogLogger).set({
      decide: { decision, function: held.function_id, ...told },
    });
    return pages.outcomePage(
      decision,
      told,
      held,
      yield* Clock.currentTimeMillis
    );
  }).pipe(
    // Only the reading above can fail, so nothing was sent.
    Effect.catchCause(() => Effect.succeed(pages.notSent))
  );

const isAnswer = Schema.is(Schema.Literals(["allow", "always", "deny"]));

const answer = (form: URLSearchParams, { place, signIn, tickets }: Desk) =>
  Effect.gen(function* takeAnswer() {
    const decision = form.get("decision");
    if (!isAnswer(decision)) {
      return pages.notFromHere;
    }
    const token = form.get("token") ?? "";
    const showing = tickets.shownAs(token, yield* Clock.currentTimeMillis);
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
    // An Allow needs the passkey again, over exactly this call. One wrong try uses the page up.
    const isProven =
      decision === "deny" ||
      (yield* Effect.isSuccess(
        signIn.proves(
          challengeOf(token, showing.held, decision),
          form.get("proof") ?? ""
        )
      ));
    const told = isProven
      ? yield* settle(showing.held, decision, place)
      : pages.notProven;
    yield* Deferred.succeed(answered, told);
    return told;
  });

/**
 * Ends one approval for the rest of a chat. Its form carries no token: posted by this page or not at
 * all, and a second tap changes nothing.
 */
const takeBack = (form: URLSearchParams, { place }: Desk) =>
  Effect.gen(function* takeAlwaysBack() {
    const id = form.get("always") ?? "";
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

const list = (folder: string) =>
  Effect.gen(function* listAll() {
    const [held, granted] = yield* Effect.all(
      [Effect.option(heldCalls), Effect.option(alwaysNow)],
      { concurrency: 2 }
    );
    if (Option.isNone(held) && Option.isNone(granted)) {
      return pages.unavailable;
    }
    const listed = Option.getOrUndefined(held);
    const calls = listed?.calls ?? [];
    const unreadable = listed?.unreadable ?? [];
    yield* remember(folder, calls);
    const waiting = calls.map((each) =>
      heldId(each.session_id, each.function_call_id)
    );
    const now = yield* Clock.currentTimeMillis;
    return pages.listPage(listed?.calls, Option.getOrUndefined(granted), now, {
      devices: deviceSection(waitingIn(folder, now), namesIn(folder).length),
      lost:
        listed === undefined
          ? ""
          : yield* lostSection(folder, [...waiting, ...unreadable]),
      unreadable: unreadable.length,
    });
  });

/** What a form does. Without a session it can only open one, or make a passkey from a link. */
const post = (
  { headers, url: path = "" }: Pick<IncomingMessage, "headers" | "url">,
  form: URLSearchParams,
  desk: Desk,
  isIn: boolean
) => {
  const { signIn } = desk;
  if (path === SIGN_IN_PATH) {
    return signIn.enter(form);
  }
  if (path === REGISTER_PATH) {
    return signIn.register(form, headers["user-agent"]);
  }
  if (![DECIDE_PATH, ALWAYS_PATH, DEVICE_PATH].includes(path)) {
    return Effect.succeed(pages.missing);
  }
  if (!isIn) {
    return signIn.ask(DECIDE_PATH);
  }
  if (path === DEVICE_PATH) {
    return desk.secondDevice.answer(form);
  }
  return path === DECIDE_PATH ? answer(form, desk) : takeBack(form, desk);
};

const get = (path: string, desk: Desk, isIn: boolean) => {
  if (path === REGISTER_PATH) {
    return Effect.succeed(linkPage);
  }
  const id = HELD_PATH.exec(path)?.groups?.id;
  if (![DECIDE_PATH, DEVICE_PATH].includes(path) && id === undefined) {
    return Effect.succeed(pages.missing);
  }
  if (!isIn) {
    return desk.signIn.ask(path);
  }
  if (path === DEVICE_PATH) {
    return desk.secondDevice.show();
  }
  return id === undefined ? list(desk.place.folder) : show(id, desk);
};

const route = (request: IncomingMessage, desk: Desk) =>
  Effect.gen(function* routeRequest() {
    const { place, sessions } = desk;
    const path = request.url ?? "";
    const isIn = Effect.gen(function* askSession() {
      return sessions.isOpen(
        request,
        place.folder,
        yield* Clock.currentTimeMillis
      );
    });
    if (request.method === "GET") {
      return yield* get(path, desk, yield* isIn);
    }
    if (!postedHere(request, place.origin)) {
      return request.method === "POST" ? pages.notFromHere : pages.missing;
    }
    const form = yield* Effect.promise(async () => await formOf(request));
    if (form === undefined) {
      return pages.notFromHere;
    }
    // Asked only now: a form can take its time, and its passkey can be forgotten meanwhile.
    return yield* post(request, form, desk, yield* isIn);
  });

export const makeListener = (place: Place) =>
  Effect.gen(function* makeDecisionListener() {
    const run = Effect.runForkWith(yield* Effect.context<IIIWorker>());
    const sessions = new Sessions();
    const signIn = new SignIn(place, sessions);
    const desk: Desk = {
      place,
      secondDevice: new SecondDevice(place, signIn),
      sessions,
      signIn,
      tickets: new Tickets(),
    };
    return createServer(
      { maxHeaderSize: 16_384, requestTimeout: 30_000 },
      (request, response) => {
        if (!isForPage(request, place)) {
          send(response, pages.notHere);
          return;
        }
        // An answer runs to its end even when the phone goes away.
        run(
          route(request, desk).pipe(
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
    yield* Effect.forkScoped(endOldForever(place.key));
  });
