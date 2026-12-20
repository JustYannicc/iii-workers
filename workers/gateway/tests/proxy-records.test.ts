import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { inspect } from "node:util";

import { Effect, Redacted, Schema } from "effect";
import { testLayer } from "iii-effect";
import { test } from "vitest";

import {
  readRecord,
  validPolicy,
  VaultRefused,
  verifySlot,
} from "../src/proxy/vault-records.ts";
import type { VaultPolicy } from "../src/proxy/vault-records.ts";

const account = "active-service";
const policy: VaultPolicy = {
  accounts: [account, "subscription", "retired"],
  expectedBackend: "testing",
  serviceAccounts: [account],
  inactiveAccounts: ["retired"],
};
const key = `pool-key.${account}`;
const envelope = `pool.${account}`;
const metadata = (name: string) => ({
  name,
  ref: `secret://${name}`,
  store: "vault",
  consumers: ["gateway"],
  backend: policy.expectedBackend,
});

interface VaultState {
  healthy: boolean;
  afterRead?: () => void;
}

const fixture = (worker = "gateway") => {
  const records = new Map<string, unknown>();
  const resolved: string[] = [];
  const checked: string[] = [];
  const value = randomBytes(32).toString("hex");
  const state: VaultState = { healthy: true };
  const layer = testLayer({
    name: worker,
    intercept: ({ functionId, payload }) => {
      switch (functionId) {
        case "secrets::status": {
          checked.push("status");
          return Effect.succeed({ key: { ok: state.healthy } });
        }
        case "secrets::get": {
          const { name } = Schema.decodeUnknownSync(
            Schema.Struct({
              name: Schema.String,
              store: Schema.Literal("vault"),
            })
          )(payload);
          checked.push(name);
          return Effect.succeed(
            records.has(name) ? records.get(name) : metadata(name)
          );
        }
        case "secrets::resolve": {
          const { ref } = Schema.decodeUnknownSync(
            Schema.Struct({ ref: Schema.String })
          )(payload);
          resolved.push(ref);
          state.afterRead?.();
          return Effect.succeed({ name: ref.slice("secret://".length), value });
        }
        default: {
          return Effect.die(new Error("unexpected vault operation"));
        }
      }
    },
  });
  return { records, resolved, checked, value, state, layer };
};

test("a service read verifies both grants on each side and hides the reference", async () => {
  const f = fixture();
  const result = await Effect.runPromise(
    readRecord(policy, account, true).pipe(Effect.provide(f.layer))
  );
  assert.deepEqual(f.checked, [
    "status",
    envelope,
    key,
    "status",
    envelope,
    key,
  ]);
  assert.deepEqual(f.resolved, [`secret://${key}`]);
  assert.ok(Redacted.value(result) === f.value);
  for (const text of [JSON.stringify(result), inspect(result)]) {
    assert.ok(!text.includes(f.value) && !text.includes(account));
  }
});

test("reject unknown slots, invalid policies and disabled trace protection before any lookup", async () => {
  const f = fixture();
  const refuse = async (options: VaultPolicy, name: string) => {
    const error = await Effect.runPromise(
      readRecord(options, name).pipe(Effect.flip, Effect.provide(f.layer))
    );
    assert.ok(error instanceof VaultRefused);
  };
  await Promise.all(
    [
      { ...policy, accounts: [] },
      { ...policy, accounts: [account, account] },
      { ...policy, accounts: [account, "retired", "bad name"] },
      { ...policy, expectedBackend: "" },
      { ...policy, serviceAccounts: ["absent"] },
      { ...policy, inactiveAccounts: [account] },
    ].map(async (invalid) => {
      assert.equal(validPolicy(invalid), false);
      await refuse(invalid, account);
    })
  );
  await refuse(policy, "unknown");
  const previous = process.env.III_DISABLE_TRACE_PAYLOADS;
  try {
    process.env.III_DISABLE_TRACE_PAYLOADS = "0";
    await refuse(policy, account);
  } finally {
    process.env.III_DISABLE_TRACE_PAYLOADS = previous;
  }
  assert.deepEqual(f.checked, []);
  assert.deepEqual(f.resolved, []);
});

test("a missing backend, wrong record or nonexclusive grant prevents resolution", async () => {
  const f = fixture();
  const read = readRecord(policy, account, true).pipe(
    Effect.flip,
    Effect.provide(f.layer)
  );
  f.state.healthy = false;
  assert.ok((await Effect.runPromise(read)) instanceof VaultRefused);
  f.state.healthy = true;
  await Promise.all(
    [key, envelope].flatMap((name) => {
      const good = metadata(name);
      return [
        null,
        { name, ref: good.ref, store: good.store, consumers: good.consumers },
        { ...good, backend: "other" },
        { ...good, name: "unrelated" },
        { ...good, ref: "env://other" },
        { ...good, store: "env" },
        { ...good, consumers: [] },
        { ...good, consumers: ["other"] },
        { ...good, consumers: ["gateway", "other"] },
        { ...good, consumers: ["gateway", "gateway"] },
      ].map(async (invalid) => {
        const isolated = fixture();
        isolated.records.set(name, invalid);
        const result = await Effect.runPromise(
          readRecord(policy, account, true).pipe(
            Effect.flip,
            Effect.provide(isolated.layer)
          )
        );
        assert.ok(result instanceof VaultRefused);
        assert.deepEqual(isolated.resolved, []);
      });
    })
  );
  assert.deepEqual(f.resolved, []);
});

test("grant drift during resolution discards the result and the next call checks again", async () => {
  const f = fixture();
  f.state.afterRead = () => {
    f.records.set(envelope, {
      ...metadata(envelope),
      consumers: ["gateway", "other"],
    });
  };
  const read = readRecord(policy, account, true).pipe(Effect.provide(f.layer));
  const error = await Effect.runPromise(Effect.flip(read));
  assert.ok(error instanceof VaultRefused);
  assert.ok(
    !inspect(error).includes(account) && !inspect(error).includes(f.value)
  );
  assert.ok(
    (await Effect.runPromise(Effect.flip(read))) instanceof VaultRefused
  );
  assert.equal(f.resolved.length, 1);
  delete f.state.afterRead;
  f.records.clear();
  assert.ok(Redacted.value(await Effect.runPromise(read)) === f.value);
  assert.equal(f.resolved.length, 2);
});

test("inactive and subscription slots never request a service grant", async () => {
  await Promise.all(
    ["retired", "subscription"].map(async (name) => {
      const f = fixture();
      await Effect.runPromise(
        verifySlot(policy, name).pipe(Effect.provide(f.layer))
      );
      assert.deepEqual(f.checked, ["status", `pool.${name}`]);
      await Effect.runPromise(
        readRecord(policy, name, true).pipe(
          Effect.flip,
          Effect.provide(f.layer)
        )
      );
      await Effect.runPromise(
        readRecord(policy, name).pipe(Effect.provide(f.layer))
      );
      assert.deepEqual(f.resolved, [`secret://pool.${name}`]);
    })
  );
});

test("a managed vault requires an exclusive grant to its configured consumer", async () => {
  await Promise.all(
    (["pools", "gateway"] as const).flatMap((worker) =>
      [["gateway"], ["pools"], ["gateway", "pools"], ["other"]].map(
        async (consumers) => {
          const f = fixture(worker);
          for (const name of [envelope, key]) {
            f.records.set(name, { ...metadata(name), consumers });
          }
          const verify = verifySlot(
            { ...policy, consumer: worker },
            account
          ).pipe(Effect.isSuccess, Effect.provide(f.layer));
          assert.equal(
            await Effect.runPromise(verify),
            consumers.length === 1 && consumers[0] === worker
          );
        }
      )
    )
  );
});
