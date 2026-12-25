// An account of the test shop while hours pass and the hourly job runs in each: when it opened the
// site, and what is kept of its missed checks.
import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { TestClock } from "effect/testing";
import { call } from "iii-effect";
import { stateList } from "iii-effect/state";

import { changed } from "../src/contracts.ts";
import { SHOWS } from "./unconfirmed-world.ts";
import type { world } from "./unconfirmed-world.ts";

export type World = ReturnType<typeof world>;

/** An egress route nobody holds up. */
export const DOWN = {
  "stand-in": { egress: "home", runs_on: "engine" },
} as const;

/** The site stops answering as its account page is asked for. */
export const goesAway = (w: World) => {
  w.hooks.onAccount = async () => {
    await Promise.resolve();
    throw new Error("the site is away");
  };
};

export const comesBack = (w: World) => {
  delete w.hooks.onAccount;
};

/** The account's route goes down right after `functionId` is called for a key of `scope`. */
export const routeDropsAt = (w: World, functionId: string, scope: string) => {
  const isAt = Schema.is(Schema.Struct({ scope: Schema.Literal(scope) }));
  w.hooks.onCall = (request) => {
    if (request.functionId === functionId && isAt(request.payload)) {
      delete w.hooks.onCall;
      w.h.change({ routes: DOWN });
    }
  };
};

/** An account connected on the session of its first sign-in. */
export const connected = (w: World) =>
  Effect.gen(function* setUp() {
    w.site.shows = SHOWS.member;
    yield* w.registered;
    const { account } = yield* w.signedInOnce();
    assert.equal(account?.state, "connected");
    w.sent.length = 0;
  });

/** How often the account page was asked for: once for each look at the account. */
export const visits = (w: World) =>
  w.sent.filter(({ path }) => path === "/account").length;

/** How often any page of the site was asked for. */
export const pages = (w: World) => w.sent.length;

/** Runs the hourly job in each of the next `count` hours: the hours it opened the site in. */
export const hours = (w: World, count: number, looks = visits) =>
  Effect.gen(function* passing() {
    const opened: number[] = [];
    for (let hour = 1; hour <= count; hour += 1) {
      const before = looks(w);
      yield* TestClock.adjust("1 hour");
      yield* w.sweep;
      if (looks(w) > before) {
        opened.push(hour);
      }
    }
    return opened;
  });

/** What is kept of missed checks and tries, for every account. */
export const keptMisses = call(stateList, { scope: "web-sessions.missed" });

/** How often observers were told of a change. */
export const told = (w: World) =>
  w.h.events.filter(({ action }) => action === changed.id).length;

export const ok = <A>(
  result:
    | { readonly _tag: "Success"; readonly success: A }
    | { readonly _tag: "Failure"; readonly failure: unknown }
) => {
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return result.success;
};
