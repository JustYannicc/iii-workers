// A key that is replaced while a value given for one person waits: where nobody can say whose the new key
// is, it can be another customer's, whose user of the same id is somebody else.
import assert from "node:assert/strict";

import { Effect, Exit, Layer } from "effect";
import { implement, serve } from "iii-effect";
import { test } from "vitest";

import { storedAccount } from "../src/accounts.ts";
import type { AccountRecord } from "../src/accounts.ts";
import { inputChanged } from "../src/contracts.ts";
import type { Service } from "../src/contracts.ts";
import { requestLive } from "../src/functions.ts";
import { askInputLive } from "../src/input-ask.ts";
import { setInputLive } from "../src/input-functions.ts";
import { aheadSecret, inputSecret } from "../src/input-names.ts";
import { inputFor } from "../src/inputs-ahead.ts";
import { bindKey } from "../src/key-bindings-store.ts";
import { destinationsOf } from "../src/key-bindings.ts";
import { linkKeyLive, linkNewKeyLive } from "../src/keys.ts";
import { registerServiceLive } from "../src/services.ts";
import { makeWorld } from "./harness.ts";
import {
  as,
  BO,
  FOR_BO,
  posted,
  provider,
  tasks,
} from "./inputs-ahead-world.ts";

const { identity, ...rest } = tasks;
assert.ok(identity !== undefined);
/** The stand-in service with a key in place of a sign-in; it cannot say whose one is. */
const unnamed: Service = {
  ...rest,
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  connecting: {
    key_from: { how: "Open Keys.", url: "https://tasks.example.com/keys" },
  },
};
const ONE = "key-of-tenant-one";
const TWO = "key-of-tenant-two";

/** Bo's password and a certificate are given, then the key is replaced as `replace` does it. */
const replacing = async (
  service: Service,
  who: { readonly email: string; readonly id: string },
  way: "kept" | "pasted" = "pasted",
  silent = false
) => {
  provider.keys.set(ONE, { email: "ada@example.com", id: "u-1" });
  provider.keys.set(TWO, who);
  const told: string[] = [];
  const made = makeWorld({ caller: { worker: "connect" } });
  const layer = serve(
    // What connect tells an open page of an input.
    implement(inputChanged, ({ input, status }) =>
      Effect.sync(() => {
        told.push(`${input} ${status}`);
        return {};
      })
    )
  ).pipe(Layer.provideMerge(made.layer));
  const exit = await Effect.runPromiseExit(
    Effect.gen(function* replaced() {
      yield* registerServiceLive.handler(service).pipe(as("tasks"));
      const linked = yield* linkNewKeyLive.handler({
        key: ONE,
        service: "tasks",
      });
      assert.ok("account" in linked);
      const { account } = linked;
      const at = { account, service: "tasks" };
      const kept = aheadSecret("tasks", account, "password");
      const certificate = inputSecret("tasks", account, "certificate");
      yield* askInputLive
        .handler({ ...at, for: BO, input: "password" })
        .pipe(as("tasks"));
      yield* setInputLive.handler({
        ...at,
        for_id: BO.id,
        input: "password",
        text: FOR_BO,
      });
      yield* setInputLive.handler({
        ...at,
        input: "certificate",
        text: "the-certificate-01234",
      });
      assert.ok(made.secrets.has(kept));
      if (silent) {
        made.refuseRemoves.add(kept);
      }
      if (way === "pasted") {
        yield* linkNewKeyLive.handler({ ...at, key: TWO });
      } else {
        made.secrets.set("TASKS_KEY_TWO", TWO);
        yield* bindKey(
          "TASKS_KEY_TWO",
          "tasks",
          undefined,
          destinationsOf(service)
        );
        yield* linkKeyLive.handler({ ...at, secret: "secret://TASKS_KEY_TWO" });
      }
      const before = provider.apiCalls.length;
      const last = told.at(-1);
      const sent = yield* Effect.exit(
        requestLive.handler({
          ...at,
          body: { password: inputFor("password", BO.id) },
          method: "POST",
          params: { user: BO.id },
          path: "/api/users/{user}",
        })
      );
      const record: AccountRecord = yield* Effect.flatMap(
        storedAccount(at),
        Effect.fromOption
      );
      return {
        certificate: made.secrets.has(certificate),
        kept: made.secrets.has(kept),
        noted: made.records("connect.inputs-kept").length,
        posted: posted(before).length,
        record,
        sent,
        told: last,
      };
    }).pipe(Effect.provide(layer))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  return exit.value;
};
const OTHERS = { email: "mia@example.com", id: "u-2" };

test.each(["pasted", "kept"] as const)(
  "a key nobody can say whose it is takes nothing given for one person along: %s",
  async (way) => {
    const seen = await replacing(unnamed, OTHERS, way);
    assert.ok(Exit.isFailure(seen.sent));
    assert.match(String(seen.sent.cause), /ask for it first/u);
    assert.equal(seen.posted, 0);
    assert.deepEqual([seen.kept, seen.noted], [false, 0]);
    assert.equal(seen.record.inputs_ahead, undefined);
    assert.equal(seen.told, "password not_given");
    // What is given for nobody in particular stays the account's, as it always did.
    assert.equal(seen.certificate, true);
    assert.deepEqual(seen.record.inputs, ["tasks:certificate"]);
  }
);

test("a store that does not delete it then is tried again, and the account has it no more", async () => {
  const seen = await replacing(unnamed, OTHERS, "pasted", true);
  assert.equal(seen.posted, 0);
  assert.deepEqual([seen.kept, seen.noted], [true, 1]);
  assert.equal(seen.record.inputs_ahead, undefined);
});

test("a key the service says is the same person's keeps it", async () => {
  const same = { email: "ada@example.com", id: "u-1" };
  const seen = await replacing({ ...unnamed, identity }, same);
  assert.ok(Exit.isSuccess(seen.sent), String(seen.sent));
  assert.equal(seen.posted, 1);
  assert.equal(seen.record.inputs_ahead, undefined);
});
