// Signing in with a passkey, and making one from a link. Neither is reached through the engine.
import { randomBytes } from "node:crypto";

import { Clock, Effect, Semaphore } from "effect";
import { EvlogLogger } from "iii-effect";

import type { Page } from "./document.ts";
import { Once } from "./once.ts";
import { askToMake, askToSign, madeWith, provenBy } from "./passkey-check.ts";
import { isInvited, keep, passkeysIn, spendInvite } from "./passkeys.ts";
import { DECIDE_PATH } from "./place.ts";
import type { Place } from "./place.ts";
import type { Sessions } from "./sessions.ts";
import * as pages from "./sign-in-page.ts";

const CHALLENGE_BYTES = 32;
const newChallenge = () => randomBytes(CHALLENGE_BYTES).toString("base64url");

/** Where a sign-in may lead: the list or one held call, on this page alone. */
const ONWARD = new RegExp(`^${DECIDE_PATH}(?:/[\\da-f]{32})?$`, "u");

export class SignIn {
  private readonly signing = new Once<string>();
  private readonly making = new Once<{
    readonly challenge: string;
    readonly link: string;
  }>();
  /** One check at a time, so a counter is never read before the last one is written. */
  private readonly checking = Semaphore.makeUnsafe(1);
  private readonly place: Place;
  private readonly sessions: Sessions;

  constructor(place: Place, sessions: Sessions) {
    this.place = place;
    this.sessions = sessions;
  }

  /** Asks for the passkey, then leads to where the person wanted to go. */
  ask(wanted: string) {
    const { place, signing } = this;
    return Effect.gen(function* askForPasskey() {
      if (passkeysIn(place.folder).length === 0) {
        return pages.nobodyYet;
      }
      const challenge = newChallenge();
      const token = signing.issue(challenge, yield* Clock.currentTimeMillis);
      return pages.signInPage(
        { get: yield* askToSign(place, challenge) },
        token,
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

  /** Opens a session for whoever signed the challenge of this token. */
  enter(form: URLSearchParams) {
    const { sessions, signing } = this;
    const proven = (challenge: string) =>
      this.proves(challenge, form.get("proof") ?? "");
    return Effect.gen(function* openSession() {
      const log = yield* EvlogLogger;
      const now = yield* Clock.currentTimeMillis;
      const challenge = signing.take(form.get("token") ?? "", now);
      if (challenge === undefined) {
        return pages.notSignedIn;
      }
      const passkey = yield* proven(challenge);
      log.set({ decide: { signed_in: true } });
      const to = form.get("to") ?? "";
      return pages.signedIn(
        ONWARD.test(to) ? to : DECIDE_PATH,
        sessions.start(passkey, now)
      );
    }).pipe(
      Effect.catchTag("NotProven", () =>
        Effect.gen(function* refuse() {
          (yield* EvlogLogger).set({ decide: { signed_in: false } });
          return pages.notSignedIn;
        })
      )
    );
  }

  /** The two steps from a link to a passkey: the token is shown valid, then used up. */
  register(form: URLSearchParams): Effect.Effect<Page, never, EvlogLogger> {
    return form.get("step") === "make"
      ? this.finish(form)
      : this.start(form.get("link") ?? "");
  }

  private start(link: string) {
    const { making, place } = this;
    return Effect.gen(function* startMaking() {
      const now = yield* Clock.currentTimeMillis;
      if (!isInvited(place.folder, link, now)) {
        return pages.linkOver;
      }
      const challenge = newChallenge();
      const token = making.issue({ challenge, link }, now);
      return pages.makePage(
        { create: yield* askToMake(place, challenge) },
        token
      );
    });
  }

  private finish(form: URLSearchParams) {
    const { making, place } = this;
    return Effect.gen(function* finishMaking() {
      const now = yield* Clock.currentTimeMillis;
      const started = making.take(form.get("token") ?? "", now);
      if (started === undefined) {
        return pages.notMade;
      }
      const { counter, passkey } = yield* madeWith(
        place,
        started.challenge,
        form.get("proof") ?? "",
        now
      );
      // Last, so that a device that failed can use its link again, and only one can use it up.
      if (!spendInvite(place.folder, started.link, now)) {
        return pages.linkOver;
      }
      keep(place.folder, passkey, counter);
      (yield* EvlogLogger).set({
        decide: { passkey_made: true, synced: passkey.synced },
      });
      return pages.madePage(passkey.synced);
    }).pipe(Effect.catchTag("NotProven", () => Effect.succeed(pages.notMade)));
  }
}
