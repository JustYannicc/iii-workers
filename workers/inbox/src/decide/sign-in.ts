// Signing in with a passkey, and making one from a link. Neither is reached through the engine.
import { randomBytes } from "node:crypto";

import { Clock, Effect, Option, Semaphore } from "effect";
import { EvlogLogger } from "iii-effect";

import type { Page } from "./document.ts";
import { Once } from "./once.ts";
import { Passes } from "./passes.ts";
import {
  askToMake,
  askToSign,
  madeWith,
  NotProven,
  provenBy,
} from "./passkey-check.ts";
import { isInvited, keep, passkeysIn, spendInvite } from "./passkeys.ts";
import { DECIDE_PATH } from "./place.ts";
import type { Place } from "./place.ts";
import type { Sessions } from "./sessions.ts";
import * as pages from "./sign-in-page.ts";
import { Tries } from "./tries.ts";

const CHALLENGE_BYTES = 32;
const newChallenge = () => randomBytes(CHALLENGE_BYTES).toString("base64url");

/** Where a sign-in may lead: the list or one held call, on this page alone. */
const ONWARD = new RegExp(`^${DECIDE_PATH}(?:/[\\da-f]{32})?$`, "u");

export class SignIn {
  private readonly passes = new Passes();
  private readonly making = new Once<{
    readonly challenge: string;
    readonly link: string;
  }>();
  /** One check at a time, so a counter is never read before the last one is written. */
  private readonly checking = Semaphore.makeUnsafe(1);
  private readonly tries = new Tries();
  private readonly place: Place;
  private readonly sessions: Sessions;

  constructor(place: Place, sessions: Sessions) {
    this.place = place;
    this.sessions = sessions;
  }

  /** Asks for the passkey, then leads to where the person wanted to go. */
  ask(wanted: string) {
    const { passes, place } = this;
    return Effect.gen(function* askForPasskey() {
      if (passkeysIn(place.folder).length === 0) {
        return pages.nobodyYet;
      }
      const now = yield* Clock.currentTimeMillis;
      const pass = passes.issue(now);
      const challenge = passes.challengeFor(pass, now) ?? "";
      return pages.signInPage(
        { get: yield* askToSign(place, challenge) },
        pass,
        ONWARD.test(wanted) ? wanted : DECIDE_PATH
      );
    });
  }

  /** Whether this passkey signed this challenge now. */
  proves(challenge: string, proof: string) {
    return provenBy(this.place, challenge, proof).pipe(
      this.checking.withPermits(1)
    );
  }

  /** Opens a session for whoever signed the challenge of this pass. */
  enter(form: URLSearchParams) {
    const { passes, sessions } = this;
    return this.limited((now) => {
      const pass = form.get("token") ?? "";
      const challenge = passes.challengeFor(pass, now);
      return challenge === undefined
        ? Effect.fail(new NotProven())
        : this.proves(challenge, form.get("proof") ?? "").pipe(
            // One that let somebody in lets nobody in again.
            Effect.filterOrFail(
              () => passes.spend(pass, now),
              () => new NotProven()
            ),
            Effect.map((passkey) => {
              const to = form.get("to") ?? "";
              return pages.signedIn(
                ONWARD.test(to) ? to : DECIDE_PATH,
                sessions.start(passkey, now)
              );
            })
          );
    }, pages.notSignedIn);
  }

  /**
   * The two steps from a link to a passkey: the token is shown valid, then used up. One passkey at a
   * time: whoever gets hold of a link can't add a device beside the person's own.
   */
  register(form: URLSearchParams) {
    return passkeysIn(this.place.folder).length > 0
      ? Effect.succeed(pages.taken)
      : this.limited(
          (now) =>
            form.get("step") === "make"
              ? this.finish(form, now)
              : this.start(form.get("link") ?? "", now),
          form.get("step") === "make" ? pages.notMade : pages.linkOver
        );
  }

  /** Runs one try, unless too many failed just now. A failed one stays counted and is answered `refused`. */
  private limited(
    attempt: (now: number) => Effect.Effect<Page, NotProven, EvlogLogger>,
    refused: Page
  ) {
    const { tries } = this;
    return Effect.gen(function* tryOnce() {
      const log = yield* EvlogLogger;
      const now = yield* Clock.currentTimeMillis;
      const begun = tries.begin(now);
      if (begun === undefined) {
        log.set({ decide: { shown: "too many tries" } });
        return pages.tooMany;
      }
      const page = yield* Effect.option(attempt(now));
      const isShown = Option.isSome(page);
      if (isShown) {
        tries.succeeded(begun);
      }
      log.set({ decide: { shown: isShown } });
      return Option.getOrElse(page, () => refused);
    });
  }

  private start(link: string, now: number) {
    const { making, place } = this;
    if (!isInvited(place.folder, link, now)) {
      return Effect.fail(new NotProven());
    }
    const challenge = newChallenge();
    const token = making.issue({ challenge, link }, now);
    return askToMake(place, challenge).pipe(
      Effect.map((create) => pages.makePage({ create }, token))
    );
  }

  private finish(form: URLSearchParams, now: number) {
    const { making, place } = this;
    const started = making.take(form.get("token") ?? "", now);
    return started === undefined
      ? Effect.fail(new NotProven())
      : madeWith(place, started.challenge, form.get("proof") ?? "", now).pipe(
          Effect.map(({ counter, passkey }) => {
            // Nothing from here on gives way to another device, so only one can be first. The link is used
            // up last: a device that failed can open it again.
            if (passkeysIn(place.folder).length > 0) {
              return pages.taken;
            }
            if (!spendInvite(place.folder, started.link, now)) {
              return pages.linkOver;
            }
            keep(place.folder, passkey, counter);
            return pages.madePage(passkey.synced);
          })
        );
  }
}
