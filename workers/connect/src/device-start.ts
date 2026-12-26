// An Identity Center sign-in started from a page of iii's console: Connections, on the service's
// row (code-sign-in.ts), or the page of the service's own worker. Only the public code and
// verification link leave the device flow, and only on the first call.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  accountFor,
  accountsOf,
  findService,
  namedIn,
  namesTaken,
  renewalWidens,
  suiteOf,
} from "./accounts.ts";
import {
  AccountLabel,
  deviceStart,
  deviceState,
  isCenter,
  NameTaken,
} from "./contracts.ts";
import type { CenterService, codeSignIn, Service } from "./contracts.ts";
import { DeviceSignIns } from "./device-sign-in.ts";
import { signInFailed } from "./failures.ts";
import { freeName } from "./own-label.ts";
import { ownerOnly } from "./owner-only.ts";
import { tidyName } from "./pages.ts";
import { nameOf, say, suiteNameOf } from "./said.ts";

const ownedCenter = Effect.fnUntraced(function* ownedCenter(id: string) {
  const service = yield* findService(id);
  (yield* EvlogLogger).set({ connect: { service: service.id } });
  yield* ownerOnly(service.id);
  if (!isCenter(service)) {
    return yield* signInFailed(
      "not_set_up",
      say("device-sign-in.not-center", { service: nameOf(service) })
    );
  }
  return service;
});

const isLabel = Schema.is(AccountLabel);

/** The account a sign-in by code is for: the one renewed, or a new one under a name of its own. */
export const accountToSignIn = Effect.fnUntraced(function* accountToSignIn(
  service: Service,
  input: { readonly account?: string; readonly again?: boolean }
) {
  const suite = suiteOf(service);
  const suggested = freeName(yield* namesTaken(suite));
  const renew = input.again === true;
  // A saved label is already exact. Tidying it again can drop a trailing dash.
  const name = renew ? input.account : tidyName(input.account ?? suggested);
  if (name === undefined || !isLabel(name)) {
    return yield* signInFailed(
      "not_set_up",
      say("device-sign-in.invalid-name")
    );
  }
  const account = yield* accountFor(suite, name);
  const existing = (yield* accountsOf(suite)).find(
    (record) => record.account === account
  );
  if (renew && renewalWidens(existing, [service.id])) {
    return yield* signInFailed(
      "not_set_up",
      say("sign-in.renew-widens", { suite: suiteNameOf(service) })
    );
  }
  return { account, named: namedIn({ suggested }, account), renew };
});

/** Starts it for whichever page asked: the service worker's own, or Connections. */
export const startCenter = (
  service: CenterService,
  input: Omit<typeof codeSignIn.input.Type, "console">
) =>
  Effect.gen(function* start() {
    const { account, named, renew } = yield* accountToSignIn(service, input);
    const signIns = yield* DeviceSignIns;
    const attempt = yield* signIns
      .begin(service, account, input.site, input.region, named, renew)
      .pipe(
        Effect.mapError((failure) =>
          !renew && failure.said?.id === "sites.kept-elsewhere"
            ? new NameTaken({ account, service: suiteOf(service) })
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
    Effect.flatMap((service) => startCenter(service, input))
  )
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
