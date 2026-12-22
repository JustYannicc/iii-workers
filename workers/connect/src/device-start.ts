// An Identity Center sign-in started from a page of iii's console: Connections, on the service's
// row, or the page of the service's own worker. Only the public code and verification link leave
// the device flow, and only on the first call.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  accountsOf,
  findService,
  namedIn,
  renewalWidens,
  suiteOf,
} from "./accounts.ts";
import {
  AccountLabel,
  codeSignIn,
  deviceStart,
  deviceState,
  isCenter,
  NameTaken,
} from "./contracts.ts";
import type { CenterService, Service } from "./contracts.ts";
import { DeviceSignIns } from "./device-sign-in.ts";
import { signInFailed } from "./failures.ts";
import { ownerOnly } from "./owner-only.ts";
import { freeName, tidyName } from "./pages.ts";
import { nameOf, say, suiteNameOf } from "./said.ts";

const centerOf = Effect.fnUntraced(function* centerOf(service: Service) {
  if (!isCenter(service)) {
    return yield* signInFailed(
      "not_set_up",
      say("device-sign-in.not-center", { service: nameOf(service) })
    );
  }
  return service;
});

const ownedCenter = Effect.fnUntraced(function* ownedCenter(id: string) {
  const service = yield* findService(id);
  (yield* EvlogLogger).set({ connect: { service: service.id } });
  yield* ownerOnly(service.id);
  return yield* centerOf(service);
});

const isLabel = Schema.is(AccountLabel);

/** Starts it for whichever page asked: the service worker's own, or Connections. */
const started = (service: CenterService, input: typeof codeSignIn.input.Type) =>
  Effect.gen(function* start() {
    const suite = suiteOf(service);
    const records = yield* accountsOf(suite);
    const suggested = freeName(records.map((record) => record.account));
    const renew = input.again === true;
    // A saved label is already exact. Tidying it again can drop a trailing dash.
    const account = renew
      ? input.account
      : tidyName(input.account ?? suggested);
    if (account === undefined || !isLabel(account)) {
      return yield* signInFailed(
        "not_set_up",
        say("device-sign-in.invalid-name")
      );
    }
    const existing = records.find((record) => record.account === account);
    if (renew && renewalWidens(existing, [service.id])) {
      return yield* signInFailed(
        "not_set_up",
        say("sign-in.renew-widens", { suite: suiteNameOf(service) })
      );
    }
    const signIns = yield* DeviceSignIns;
    const attempt = yield* signIns
      .begin(
        service,
        account,
        input.site,
        input.region,
        namedIn({ suggested }, account),
        renew
      )
      .pipe(
        Effect.mapError((failure) =>
          !renew && failure.said?.id === "sites.kept-elsewhere"
            ? new NameTaken({ account, service: suite })
            : failure
        )
      );
    const first = yield* signIns.state(attempt, service.id);
    if (first?._tag !== "Waiting") {
      return yield* signInFailed("expired", say("device-sign-in.over"));
    }
    return {
      account,
      attempt,
      code: first.code,
      expires_at: new Date(first.expiresAt).toISOString(),
      link: first.link,
    };
  });

export const deviceStartLive = implement(deviceStart, (input) =>
  ownedCenter(input.service).pipe(
    Effect.flatMap((service) => started(service, input))
  )
);

export const codeSignInLive = implement(codeSignIn, (input) =>
  Effect.gen(function* codeSignInHandler() {
    const service = yield* findService(input.service);
    (yield* EvlogLogger).set({ connect: { service: service.id } });
    return yield* started(yield* centerOf(service), input);
  })
);

export const deviceStateLive = implement(deviceState, (input) =>
  Effect.gen(function* state() {
    const service = yield* ownedCenter(input.service);
    const current = yield* (yield* DeviceSignIns).state(
      input.attempt,
      service.id
    );
    (yield* EvlogLogger).set({ connect: { device: current?._tag ?? "over" } });
    if (current === undefined) {
      return {
        state: "over",
        reason: say("device-sign-in.over").text,
      } as const;
    }
    if (current._tag === "Waiting") {
      return { state: "waiting" } as const;
    }
    if (current._tag === "Done") {
      return { state: "connected", account: current.record.account } as const;
    }
    return { state: "failed", reason: current.reason } as const;
  })
);
