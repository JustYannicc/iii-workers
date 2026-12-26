// An account renamed by a connect from before titles, which moved its record, its sign-in and its
// place as the default to the new name, and left the old one free for another account.
import assert from "node:assert/strict";

import { Effect, Option } from "effect";
import { call } from "iii-effect";
import { stateTake } from "iii-effect/state";

import {
  defaultOf,
  keyOf,
  saveAccount,
  setDefault,
  storedAccount,
} from "../src/accounts.ts";
import { tokenName, TokenStore } from "../src/token-store.ts";

export const renamedBefore = (service: string, from: string, to: string) =>
  Effect.gen(function* movedRecord() {
    const kept = yield* storedAccount({ account: from, service });
    assert.ok(Option.isSome(kept), `${service} has no ${from}`);
    const wasDefault = Option.contains(yield* defaultOf(service), from);
    yield* saveAccount({ ...kept.value, account: to, named: true });
    yield* call(stateTake, {
      key: keyOf(service, from),
      scope: "connect.accounts",
    });
    const store = yield* TokenStore;
    const grant = yield* store.read(tokenName(service, from));
    if (Option.isSome(grant)) {
      const next = tokenName(service, to);
      yield* store.write(next, grant.value, yield* store.read(next));
      yield* store.remove(tokenName(service, from));
    }
    if (wasDefault) {
      yield* setDefault(service, to);
    }
  });
