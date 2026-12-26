// The yes to a second device, given on the one that decides already. It is signed by that one's passkey
// over exactly the new device's key, so neither a session nor a page left open can let another one in.
import { createHash } from "node:crypto";

import { Clock, Effect, Option } from "effect";
import { call, EvlogLogger, saidOnce } from "iii-effect";
import { notify } from "notify/contracts";
import { canonicalJson } from "person-approval/canonical";

import * as pages from "./device-page.ts";
import type { Page } from "./document.ts";
import { Once } from "./once.ts";
import { usedUp } from "./page.ts";
import { askToSign } from "./passkey-check.ts";
import { nameOf } from "./passkeys.ts";
import type { Passkey } from "./passkeys.ts";
import type { Place } from "./place.ts";
import type { SignIn } from "./sign-in.ts";
import { admit, refuse, waitingIn } from "./waiting-device.ts";

/** What the yes signs: this showing, and exactly this key. */
export const challengeOf = (token: string, { id, publicKey }: Passkey) =>
  createHash("sha256")
    .update(canonicalJson({ for: "inbox.device", id, publicKey, token }))
    .digest("base64url");

/** Says it where the person hears of everything else, in case it was somebody else at their phone. */
const tellOfIt = (name: string) =>
  call(
    notify,
    {
      body: "If this wasn't you, remove it on the computer that manages this installation.",
      deliveryId: `device/${name}`,
      title: "A second device can decide in Inbox",
    },
    { timeout: "5 seconds" }
  ).pipe(saidOnce("telling the person of a second device", { say: "kind" }));

export class SecondDevice {
  private readonly shown = new Once<Passkey>();
  private readonly place: Place;
  private readonly signIn: SignIn;

  constructor(place: Place, signIn: SignIn) {
    this.place = place;
    this.signIn = signIn;
  }

  /** The question, about the one that waits now. */
  show() {
    const { place, shown } = this;
    return Effect.gen(function* showWaiting() {
      const now = yield* Clock.currentTimeMillis;
      const waiting = waitingIn(place.folder, now);
      if (waiting === undefined) {
        return pages.deviceGone;
      }
      const token = shown.issue(waiting.passkey, now);
      const get = yield* askToSign(place, challengeOf(token, waiting.passkey));
      return pages.devicePage(waiting, now, { add: { get }, token });
    });
  }

  /** Takes the one answer to a showing. A no needs the session alone. */
  answer(
    form: URLSearchParams
  ): Effect.Effect<
    Page,
    never,
    Effect.Services<ReturnType<typeof tellOfIt>> | EvlogLogger
  > {
    const { place, shown, signIn } = this;
    return Effect.gen(function* takeAnswer() {
      const log = yield* EvlogLogger;
      const token = form.get("token") ?? "";
      const passkey = shown.take(token, yield* Clock.currentTimeMillis);
      if (passkey === undefined) {
        return usedUp;
      }
      if (form.get("device") !== "add") {
        const now = yield* Clock.currentTimeMillis;
        const isRefused = refuse(place.folder, passkey, now);
        log.set({ decide: { device: isRefused ? "refused" : "gone" } });
        return isRefused ? pages.deviceRefused : pages.deviceGone;
      }
      const saidBy = yield* Effect.option(
        signIn.proves(challengeOf(token, passkey), form.get("proof") ?? "")
      );
      if (Option.isNone(saidBy)) {
        log.set({ decide: { device: "not_proven" } });
        return pages.deviceNotProven;
      }
      const now = yield* Clock.currentTimeMillis;
      const isIn = admit(place.folder, passkey, { now, saidBy: saidBy.value });
      log.set({ decide: { device: isIn ? "added" : "gone" } });
      if (!isIn) {
        return pages.deviceGone;
      }
      yield* tellOfIt(nameOf(passkey.id));
      return pages.deviceAdded;
    });
  }
}
