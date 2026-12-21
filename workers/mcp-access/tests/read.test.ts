import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import type { WideEvent } from "evlog";
import { CallFailed, call, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import { read } from "../src/contracts.ts";
import { readLive } from "../src/read.ts";
import { settings } from "../src/settings.ts";

const server = "cloudflare-example";
const tool = "dns_records";
const input = { server, tool, arguments: { zone: "private-zone" } };
const original = "0123456789abcdef0123456789abcdef";
const renewal = "fedcba9876543210fedcba9876543210";
const fingerprint = "a".repeat(64);
const binding = { fingerprint, generation: original, identity: null };
const grant = {
  server,
  service: "cloudflare",
  label: "example",
  binding,
  agents: ["*"],
  granted_at: 123,
};
const live = { server, ...binding, signed_in: true };
const identity = {
  issuer: "issuer",
  subject: "subject",
  account_id: "account",
  zone_ids: ["a", "b"],
};
const identified = { ...binding, identity };
const mcp = { server, tool, annotations: { readOnlyHint: true } };
const info = {
  function_id: `mcp::${server}::${tool}`,
  worker_name: "mcp-client",
  metadata: { mcp },
};
const output = { result: { records: ["private-answer"] } };
const defaults = Schema.decodeUnknownSync(settings.schema)({});
const listId = "connect::mcp-grants::list";
const bindingId = "mcp-client::managed::binding";
const infoId = "engine::functions::info";
const invokeId = "mcp-client::managed::invoke";
const throughGrant = [listId];
const throughBinding = [...throughGrant, bindingId];
const throughInfo = [...throughBinding, infoId];
const throughInvoke = [...throughInfo, invokeId];

interface Scenario {
  readonly grants?: readonly unknown[];
  readonly current?: unknown;
  readonly registered?: unknown;
  readonly config?: typeof settings.schema.Type | "loading";
  readonly name?: string;
  readonly reply?: unknown;
  readonly fail?: string;
}

const run = async (scenario: Scenario) => {
  const events: WideEvent[] = [];
  const calls: string[] = [];
  const invocations: unknown[] = [];
  const name = scenario.name ?? tool;
  const worker = serve(readLive).pipe(
    Layer.provide(
      scenario.config === "loading"
        ? settings.layer
        : settings.of(scenario.config ?? defaults)
    ),
    Layer.provideMerge(
      testLayer({
        name: "mcp-access",
        onEvent: (event) => {
          events.push(event);
        },
        intercept: ({ functionId, payload }, proceed) => {
          if (!throughInvoke.includes(functionId)) {
            return proceed;
          }
          calls.push(functionId);
          if (functionId === scenario.fail) {
            if (functionId === invokeId) {
              invocations.push(payload);
            }
            return Effect.fail(
              new CallFailed({
                code: "TIMEOUT",
                functionId,
                message: "no answer",
              })
            );
          }
          switch (functionId) {
            case listId: {
              assert.deepEqual(payload, {});
              return Effect.succeed({ grants: scenario.grants ?? [grant] });
            }
            case bindingId: {
              assert.deepEqual(payload, { server });
              return Effect.succeed(scenario.current ?? live);
            }
            case infoId: {
              const id = `mcp::${server}::${name}`;
              assert.deepEqual(payload, { function_id: id });
              return Effect.succeed(
                scenario.registered ?? {
                  ...info,
                  function_id: id,
                  metadata: { mcp: { ...mcp, tool: name } },
                }
              );
            }
            default: {
              invocations.push(payload);
              return Effect.succeed(scenario.reply ?? output);
            }
          }
        },
      })
    )
  );
  const result = await Effect.runPromise(
    Effect.result(call(read, { ...input, tool: name })).pipe(
      Effect.provide(worker)
    )
  );
  const decision = result._tag === "Failure" ? result.failure._tag : "allowed";
  assert.partialDeepStrictEqual(
    events.find((event) => event.decision !== undefined),
    { server, tool: name, decision }
  );
  assert.doesNotMatch(JSON.stringify(events), /private-zone|private-answer/u);
  return { result, calls, invocations };
};

const refuse =
  (scenario: Scenario, failure: string, expected: readonly string[]) =>
  async () => {
    const { calls, invocations, result } = await run(scenario);
    assert.deepEqual(calls, expected);
    assert.equal(invocations.length, expected.includes(invokeId) ? 1 : 0);
    assert.ok(result._tag === "Failure");
    assert.equal(result.failure._tag, failure);
  };

test("reads DNS with exactly the granted binding and returns the tool's result", async () => {
  const { calls, invocations, result } = await run({
    registered: {
      ...info,
      metadata: { mcp, ui: { visibility: ["app", "model"] } },
    },
  });
  assert.deepEqual(calls, throughInvoke);
  assert.deepEqual(invocations, [{ ...input, expect: binding }]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, output);
});

test("a grant with an identity sends no identity to the client", async () => {
  const { invocations, result } = await run({
    grants: [{ ...grant, binding: identified }],
  });
  assert.ok(result._tag === "Success");
  assert.deepEqual(invocations, [{ ...input, expect: binding }]);
});

test("no grant", refuse({ grants: [] }, "NoGrant", throughGrant));
test(
  "another server's grant",
  refuse(
    { grants: [{ ...grant, server: "cloudflare-other" }] },
    "NoGrant",
    throughGrant
  )
);
for (const agents of [[], ["agent"], ["*", "agent"], ["*", "*"]]) {
  test(
    `a grant for agents ${JSON.stringify(agents)} is not Connect's answer`,
    refuse({ grants: [{ ...grant, agents }] }, "Unavailable", throughGrant)
  );
}
test(
  "grant with a malformed fingerprint",
  refuse(
    { grants: [{ ...grant, binding: { ...binding, fingerprint: "fp" } }] },
    "Unavailable",
    throughGrant
  )
);

for (const [why, current] of Object.entries({
  "signed out": { ...live, signed_in: false },
  "null generation": { ...live, generation: null },
  "omitted generation": {
    server,
    fingerprint,
    signed_in: true,
    identity: null,
  },
})) {
  test(why, refuse({ current }, "NotSignedIn", throughBinding));
}
for (const [why, current] of Object.entries({
  "wrong binding server": { ...live, server: "other" },
  "changed fingerprint": { ...live, fingerprint: "new" },
  "changed generation": { ...live, generation: renewal },
})) {
  test(why, refuse({ current }, "AccountChanged", throughBinding));
}
test(
  "settings still loading",
  refuse({ config: "loading" }, "Unavailable", throughBinding)
);
test(
  "changed generation with the granted identity",
  refuse(
    {
      grants: [{ ...grant, binding: identified }],
      current: { ...live, generation: renewal },
    },
    "AccountChanged",
    throughBinding
  )
);
for (const [why, current] of Object.entries({
  "another generation format": { ...live, generation: "next" },
  "uppercase generation": { ...live, generation: original.toUpperCase() },
})) {
  test(
    `client reports ${why}`,
    refuse({ current }, "AccountChanged", throughBinding)
  );
}
test(
  "client reports an identity it does not support",
  refuse({ current: { ...live, identity } }, "Unavailable", throughBinding)
);
for (const [code, failure] of Object.entries({
  NOT_OWNER: "NotOwner",
  UNAVAILABLE: "Unavailable",
  INVALID_ENTRY: "InvalidEntry",
  BINDING_MISMATCH: "AccountChanged",
  TOOL_REFUSED: "ToolRefused",
  MANUAL_CONFLICT: "Unavailable",
  FINGERPRINT_MISMATCH: "AccountChanged",
})) {
  test(
    `binding refuses ${code}`,
    refuse({ current: { error: { code } } }, failure, throughBinding)
  );
}
for (const [fail, expected] of [
  [listId, throughGrant],
  [bindingId, throughBinding],
  [infoId, throughInfo],
  [invokeId, throughInvoke],
] as const) {
  test(`${fail} not answering`, refuse({ fail }, "Unavailable", expected));
}
test(
  "unreadable tool metadata",
  refuse({ registered: { function_id: "x" } }, "Unavailable", throughInfo)
);
test("reads whoami by default", async () => {
  const { calls, result } = await run({ name: "whoami" });
  assert.deepEqual(calls, throughInvoke);
  assert.ok(result._tag === "Success");
});

test(
  "grant with a malformed generation",
  refuse(
    { grants: [{ ...grant, binding: { ...binding, generation: "original" } }] },
    "Unavailable",
    throughGrant
  )
);

test(
  "unreviewed tool",
  refuse({ name: "another_read" }, "NotAReviewedRead", throughBinding)
);
test(
  "reviewed for another service",
  refuse(
    { config: { reviewedReads: [{ prefix: "other-", reads: [tool] }] } },
    "NotAReviewedRead",
    throughBinding
  )
);
for (const name of ["execute", "docs", "search"]) {
  const config = { reviewedReads: [{ prefix: "cloudflare-", reads: [name] }] };
  test(`settings exclude ${name}`, () => {
    assert.equal(Schema.is(settings.schema)(config), false);
  });
  test(
    `never calls ${name} even if configured`,
    refuse({ config, name }, "NotAReviewedRead", throughBinding)
  );
}

for (const [why, metadata] of Object.entries({
  unmarked: { mcp: { server, tool } },
  write: { mcp: { ...mcp, annotations: { readOnlyHint: false } } },
  "string hint": { mcp: { ...mcp, annotations: { readOnlyHint: "true" } } },
  views: { mcp: { ...mcp, views: true } },
  internal: { mcp, internal: true },
  "app only": { mcp, ui: { visibility: ["app"] } },
  "another server": { mcp: { ...mcp, server: "other" } },
  "another tool": { mcp: { ...mcp, tool: "other" } },
})) {
  test(
    `refuses metadata for ${why}`,
    refuse(
      { registered: { ...info, metadata } },
      "NotMarkedReadOnly",
      throughInfo
    )
  );
}
test(
  "different function id",
  refuse(
    { registered: { ...info, function_id: "other" } },
    "NotMarkedReadOnly",
    throughInfo
  )
);
test(
  "different worker",
  refuse(
    { registered: { ...info, worker_name: "other" } },
    "NotMarkedReadOnly",
    throughInfo
  )
);

for (const [code, failure] of Object.entries({
  NOT_OWNER: "NotOwner",
  UNAVAILABLE: "Unavailable",
  INVALID_ENTRY: "InvalidEntry",
  BINDING_MISMATCH: "AccountChanged",
  TOOL_REFUSED: "ToolRefused",
  MANUAL_CONFLICT: "Unavailable",
  FINGERPRINT_MISMATCH: "AccountChanged",
})) {
  test(
    `dispatch refuses ${code}`,
    refuse({ reply: { error: { code } } }, failure, throughInvoke)
  );
}
