import assert from "node:assert/strict";

import { Effect, Ref, Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { SCOPE } from "../src/classes.ts";
import {
  classify,
  functions,
  holdServer,
  preCall,
  releaseServer,
  status,
} from "../src/contracts.ts";
import { firstMatch } from "../src/globs.ts";
import { DEFAULT_DENY } from "../src/settings.ts";
import {
  defaults,
  guard,
  hold,
  pattern,
  registered,
  release,
  server,
  tool,
} from "./server-guard.ts";

const list = call(functions, { only: "all" });
const report = call(status, {});

test("only Connect may hold or release, even with an empty deny list", async () => {
  const worker = guard();
  const contracts = [holdServer, releaseServer];
  const modes = ["list", "default_deny"] as const;
  const decisions = await Promise.all(
    contracts.flatMap(({ internal, observable, callerBound, id }) => {
      assert.equal(internal, true);
      assert.equal(observable, false);
      assert.equal(callerBound, true);
      assert.notEqual(firstMatch(DEFAULT_DENY, id, "default"), undefined);
      return modes.map(
        async (mode) =>
          await worker.run(call(preCall, { call: { function_id: id } }), {
            definition: { deny: [], mode },
          })
      );
    })
  );
  for (const result of decisions) {
    assert.equal(result.decision, "deny");
  }
  await Promise.all(
    (
      [
        null,
        { worker: "harness" },
        { worker: "connect", recognised: "elsewhere" },
        { worker: "connect", recognised: "unanswered" },
      ] as const
    ).map(async (caller) => {
      const failures = await worker.run(
        Effect.all([Effect.flip(hold), Effect.flip(release)]),
        { caller }
      );
      for (const refusal of failures) {
        assert.equal(refusal._tag, "ServerNotHeld");
        assert.equal(refusal.code, "not_connect");
      }
    })
  );
  assert.deepEqual(worker.writes(), []);
});

test("one exact name on both calls, including the first and last allowed lengths", async () => {
  const worker = guard();
  await Promise.all(
    [
      "",
      "-a",
      "A",
      "notes_work",
      "notes-*",
      "default/notes",
      "mcp::notes",
      "a".repeat(25),
    ].map(async (name) => {
      const errors = await worker.run(
        Effect.all([
          Effect.flip(call(holdServer, { server: name })),
          Effect.flip(call(releaseServer, { server: name })),
        ])
      );
      assert.deepEqual(
        errors.map((e) => e.code),
        ["name_invalid", "name_invalid"]
      );
    })
  );
  assert.deepEqual(worker.writes(), []);
  await Promise.all(
    ["0", "a".repeat(24)].map(async (name) => {
      const answer = await guard().run(call(holdServer, { server: name }));
      assert.equal(answer.held, true);
    })
  );
});

test("a whole server, a service and the service's bare name belong to the definition", async () => {
  const worker = guard();
  await Promise.all(
    [
      { deny: ["mcp::*"] },
      { deny: ["default/mcp::notes-*::*"] },
      { reads: [pattern] },
      { asks: ["other/mcp::notes-*::*"] },
      { trustedMcpServers: ["notes-*"] },
    ].map(async (definition) => {
      const error = await worker.run(Effect.flip(hold), { definition });
      assert.equal(error.code, "named_already");
    })
  );
  await Promise.all(
    [{ asks: ["mcp::notes-*::*"] }, { trustedMcpServers: ["notes-*"] }].map(
      async (definition) => {
        const error = await worker.run(
          Effect.flip(call(holdServer, { server: "notes" })),
          { definition }
        );
        assert.equal(error.code, "named_already");
      }
    )
  );
  assert.deepEqual(worker.writes(), []);
  const definition = {
    deny: [tool],
    reads: ["mcp::notes-*::find"],
    asks: [tool],
    trustedMcpServers: [server],
  };
  const answer = await worker.run(hold, { definition });
  assert.equal(answer.held, true);
});

// The previous guard tried this decoder on every key except rate/.
const oldChoice = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      class: Schema.Literals(["reads", "asks", "never"]),
      worker: Schema.String,
      version: Schema.NullOr(Schema.String),
    })
  )
);

test("the gate first, then a record an older guard ignores, then the reverse after a restart", async () => {
  assert.deepEqual(defaults.holdServersAlsoIn, []);
  const initial = {
    rules: ["z", "a"],
    always_ask: ["b", "a", "a"],
    never: ["x"],
    other: [pattern, "b"],
    another: ["y"],
    policy: { name: "review", nested: [1, null] },
  };
  const worker = guard(initial);
  const definition = { holdServersAlsoIn: ["other", "another", "another"] };
  const answer = await worker.run(hold, { definition });
  assert.deepEqual(answer, { server, held: true, added_to_gate: true });
  assert.deepEqual(worker.writes(), ["configuration::set", "state::set"]);
  const expected = {
    ...initial,
    always_ask: [...initial.always_ask, pattern],
    another: ["y", pattern],
  };
  assert.equal(JSON.stringify(worker.stored()), JSON.stringify(expected));
  const record = worker.read();
  assert.ok(Schema.is(Schema.String)(record));
  assert.equal(oldChoice(record)._tag, "None");
  assert.deepEqual(await worker.run(hold), {
    server,
    held: true,
    added_to_gate: false,
  });
  await worker.run(
    call(classify, {
      functions: [{ namespace: "server", function_id: server }],
      class: "clear",
    })
  );
  assert.equal(worker.read(), record);
  assert.deepEqual(await worker.run(release), { server, held: false });
  assert.deepEqual(await worker.run(release), { server, held: false });
  assert.deepEqual(worker.writes(), [
    "configuration::set",
    "state::set",
    "state::delete",
    "configuration::set",
  ]);
  assert.equal(JSON.stringify(worker.stored()), JSON.stringify(initial));
  assert.equal(worker.read(), null);
});

test("leave a person's pattern in place even when the guard added nothing", async () => {
  const initial = { always_ask: [pattern] };
  const worker = guard(initial);
  const answer = await worker.run(hold);
  assert.equal(answer.added_to_gate, false);
  const after = await worker.run(report);
  assert.deepEqual(after.held_servers, [server]);
  await worker.run(release);
  assert.deepEqual(worker.writes(), ["state::set", "state::delete"]);
  assert.deepEqual(worker.stored(), initial);
});

test("a function choice under server/ is neither a choice nor a hold", async () => {
  const worker = guard();
  worker.state("state::set", {
    scope: SCOPE,
    key: `server/${server}`,
    value: JSON.stringify({ class: "reads", worker: "notes", version: null }),
  });
  const answer = await worker.run(list, {
    functions: [registered(server, "notes", "server")],
  });
  assert.deepEqual(answer.held_servers, []);
  assert.equal(answer.functions[0]?.standing, "unclassified");
});

test("an unreadable gate never changes either store, including on release", async () => {
  await Promise.all(
    [null, [], { never: "no" }, { always_ask: [9] }, { other: [true] }].map(
      async (entry) => {
        const worker = guard(entry);
        const definition = { holdServersAlsoIn: ["other"] };
        const failedHold = await worker.run(Effect.flip(hold), { definition });
        assert.equal(failedHold.code, "gate_unavailable");
        assert.deepEqual(worker.writes(), []);
        Effect.runSync(Ref.set(worker.entry, {}));
        await worker.run(hold, { definition });
        Effect.runSync(Ref.set(worker.entry, entry));
        const failedRelease = await worker.run(Effect.flip(release));
        assert.equal(failedRelease.code, "gate_unavailable");
        assert.deepEqual(worker.writes(), ["configuration::set", "state::set"]);
        const after = await worker.run(report);
        assert.deepEqual(after.held_servers, [server]);
      }
    )
  );
});

test("a failed write leaves at worst an extra question", async () => {
  await Promise.all(
    ["configuration::get", "configuration::set", "state::set"].map(
      async (fail) => {
        const worker = guard();
        const error = await worker.run(Effect.flip(hold), { fail });
        assert.equal(error.code, "gate_unavailable");
        if (fail === "state::set") {
          assert.match(error.message, /not held.*gate may still ask/u);
          assert.deepEqual(worker.stored(), {
            always_ask: [pattern],
            rules: [],
          });
        }
        const after = await worker.run(report);
        assert.deepEqual(after.held_servers, []);
      }
    )
  );
  const worker = guard();
  await worker.run(hold);
  const failRelease = async (fail: string, expected: string[]) => {
    const error = await worker.run(Effect.flip(release), { fail });
    assert.equal(error.code, "gate_unavailable");
    const after = await worker.run(report);
    assert.deepEqual(after.held_servers, expected);
    assert.deepEqual(worker.stored(), { always_ask: [pattern], rules: [] });
  };
  await failRelease("state::delete", [server]);
  await failRelease("configuration::set", []);
});

test("a lost answer from state cannot revive a failed hold after restart", async () => {
  const worker = guard();
  const error = await worker.run(Effect.flip(hold), {
    loseAnswer: "state::set",
  });
  assert.equal(error.code, "gate_unavailable");
  assert.equal(worker.read(), null);
  const after = await worker.run(report);
  assert.deepEqual(after.held_servers, []);
});

test("hold, classify and release serialize their reads and both writes", async () => {
  const worker = guard();
  const choose = call(classify, {
    class: "asks",
    functions: [{ namespace: "default", function_id: tool }],
  });
  await worker.run(Effect.all([hold, choose], { concurrency: 2 }));
  const entry = Schema.decodeUnknownSync(
    Schema.Struct({ always_ask: Schema.Array(Schema.String) })
  )(worker.stored());
  assert.deepEqual(new Set(entry.always_ask), new Set([pattern, tool]));
  const second = "mcp::notes-work::move";
  await worker.run(
    Effect.all(
      [
        release,
        call(classify, {
          class: "asks",
          functions: [{ namespace: "default", function_id: second }],
        }),
      ],
      { concurrency: 2 }
    ),
    { functions: [registered(tool), registered(second)] }
  );
  assert.deepEqual(worker.stored(), { always_ask: [tool, second], rules: [] });
  assert.deepEqual(worker.unlocked, []);
});
