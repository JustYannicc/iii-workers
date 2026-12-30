// What stands between a picked login and the browser: the person hears of it first, and only so many
// different ones go within an hour.
import { randomUUID } from "node:crypto";

import { Clock, Config, Context, Effect, Layer } from "effect";
import { call } from "iii-effect";

import { notifyPerson, withdrawNotice } from "./callees.ts";
import { Refused } from "./refusals.ts";

/** How long notify may take to confirm. With 1Password's own answer it stays below the browser's 8 seconds. */
const CONFIRM = "3 seconds";
const TAKE_BACK = "1 second";
/** More different logins than a person signs in with, one after the other. */
const MOST_AN_HOUR = 5;
const HOUR_MS = 3_600_000;

/** What went lately. In memory: a worker that starts again begins anew. */
interface Lately {
  /** When each login last went, by its id. */
  readonly logins: Map<string, number>;
  /** When the person last heard that one was held back. */
  heldBackAt: number;
}

export class Handing extends Context.Service<
  Handing,
  {
    readonly lately: Lately;
    /** The environment's to say, so that it doesn't change while the worker runs. */
    readonly tellsFirst: boolean;
  }
>()("onepassword/Handing") {}

export const handingLayer = Layer.effect(
  Handing,
  Config.String("OP_LOGINS_TELL").pipe(
    Config.withDefault(""),
    // Written but not understood tells first.
    Effect.map((said) => !["", "no"].includes(said.trim().toLowerCase())),
    Effect.orElseSucceed(() => true),
    Effect.map((tellsFirst) => ({
      lately: { heldBackAt: Number.NEGATIVE_INFINITY, logins: new Map() },
      tellsFirst,
    }))
  )
);

/** The site as a device shows it: notify takes a name that starts with `www.` for an address. */
const siteOf = ({ host }: URL) => host.replace(/^www\./u, "");

const STOP =
  "Wasn\u2019t you? In iii\u2019s settings for onepassword, empty \u201CVault with your website logins\u201D. Then delete iii\u2019s token for it in 1Password";

/**
 * One notice, confirmed or a failure. The login's title goes into the details: people write accounts
 * into it, and a device may show the rest while it is locked.
 */
const tell = (notice: {
  readonly body: string;
  readonly details: string;
  readonly title: string;
}) =>
  Effect.gen(function* tellOnce() {
    const deliveryId = randomUUID();
    yield* call(notifyPerson, { ...notice, deliveryId }).pipe(
      Effect.timeout(CONFIRM),
      Effect.tapError(() =>
        // Nothing comes of it after all, so notify must not go on trying to say that it did.
        call(withdrawNotice, { deliveryId }).pipe(
          Effect.timeout(TAKE_BACK),
          Effect.ignore
        )
      )
    );
  });

/** Counts the login in, unless as many others went within the hour. True when it is a new one. */
const countIn = ({ logins }: Lately, id: string, now: number) => {
  for (const [other, at] of logins) {
    if (at <= now - HOUR_MS) {
      logins.delete(other);
    }
  }
  const isNew = !logins.has(id);
  if (isNew && logins.size >= MOST_AN_HOUR) {
    return;
  }
  logins.set(id, now);
  return { isNew };
};

/** Lets the login go to `page`, or fails with why it does not. */
export const mayGo = (id: string, title: string, page: URL) =>
  Effect.gen(function* letGo() {
    const { lately, tellsFirst } = yield* Handing;
    const now = yield* Clock.currentTimeMillis;
    const details = `The login: \u201C${title}\u201D`;
    const counted = countIn(lately, id, now);
    if (counted === undefined) {
      if (tellsFirst && lately.heldBackAt <= now - HOUR_MS) {
        yield* tell({
          body: `${MOST_AN_HOUR} other logins from 1Password were used within an hour, so iii holds back every further one for now. ${STOP}.`,
          details,
          title: `iii held back a login for ${siteOf(page)}`,
        }).pipe(
          Effect.andThen(
            Effect.sync(() => {
              lately.heldBackAt = now;
            })
          ),
          // Held back all the same; the next one tries to say it again.
          Effect.ignore
        );
      }
      return yield* new Refused({ problem: "logins_held_back" });
    }
    if (tellsFirst) {
      yield* tell({
        body: `With a login from 1Password. ${STOP}, and change that password.`,
        details,
        title: `iii is signing in at ${siteOf(page)}`,
      }).pipe(
        Effect.tapError(() =>
          Effect.sync(() => {
            if (counted.isNew) {
              lately.logins.delete(id);
            }
          })
        ),
        Effect.mapError(() => new Refused({ problem: "login_not_told" }))
      );
    }
  });
