import assert from "node:assert/strict";

import {
  AccountNotFound,
  getAccount,
  isServiceAccount,
} from "connect/contracts";
import { withConnect } from "connect/testing";
import { Effect, Layer } from "effect";
import { call, implement, serve } from "iii-effect";
import { withWebSessions } from "web-sessions/testing";
import type { Pages } from "web-sessions/testing";

import { watchingLive } from "../src/functions.ts";
import { web } from "../src/service.ts";
import { settings } from "../src/settings.ts";
import { nebula } from "../src/site.ts";

export const start = async (pages: Pages, include = true) => {
  // Bridge the two in-memory engines at Connect's account lookup only.
  const connect = withConnect(
    Layer.empty,
    { status: 500, body: null },
    { account: { account: "personal" }, service: web.service }
  );
  const accounts = implement(getAccount, (input) =>
    Effect.gen(function* accountLookup() {
      const selected = yield* Effect.promise(
        async () => await connect.run(call(getAccount, input))
      );
      assert.ok(selected._tag === "Success");
      const record = selected.success;
      // Nebula's accounts are web sign-ins, never a worker's own steps.
      assert.ok(isServiceAccount(record));
      if (record.account === "unknown") {
        return yield* new AccountNotFound({
          account: record.account,
          service: input.service,
          available: ["personal", "work"],
          sign_in_url: record.sign_in_url,
        });
      }
      return record.account === "disconnected"
        ? { ...record, status: "needs_sign_in" as const }
        : record;
    })
  );
  return await withWebSessions(nebula, pages, {
    accounts: ["personal", "work"],
    functions: serve(accounts, ...watchingLive).pipe(
      Layer.provide(settings.of({ include_podcasts: include }))
    ),
  });
};
