import { expect, it } from "vitest";

import { run } from "../src/cli.ts";
import { adminFixture } from "./admin-fixture.ts";

const models = ["admin", "models"];
const provider = "provider:test_v2";
const model = "vendor/demo-latest@0.1";
const set = [...models, "set", provider, model, "disable", "--revision", "17"];
const slot = ["admin", "status", "slot-a"];
const pair = { provider, model, enabled: true };

it("shows only canonical pairs and the observed revision and sends that exact revision once", async () => {
  const f = adminFixture();
  await f.signed();
  f.replies.push(
    Response.json({
      models: [pair, { ...pair, model: "other", enabled: false }],
      revision: 17,
    }),
    Response.json({ revision: 18 })
  );
  await run(f.rt, models);
  await run(f.rt, set);
  expect(f.notes).toEqual([
    `Revision 17\nProvider Model Status\n${provider} ${model} enabled\n${provider} other disabled`,
    "Policy updated. Revision 18.",
  ]);
  expect(f.requests.map((r) => new URL(r.url).pathname)).toEqual([
    "/pool/v1/models/policy",
    "/pool/v1/models/set-enabled",
  ]);
  expect(await f.requests[0]?.json()).toEqual({});
  expect(await f.requests[1]?.json()).toEqual({
    provider,
    model,
    enabled: false,
    revision: 17,
  });
  expect(f.sessions).toHaveLength(2);
  expect(f.output).toEqual([]);
});

it("reports the same revision as unchanged", async () => {
  const f = adminFixture();
  await f.signed();
  f.replies.push(Response.json({ revision: 17 }));
  await run(f.rt, [
    ...models,
    "set",
    provider,
    model,
    "enable",
    "--revision=17",
  ]);
  expect(f.notes).toEqual(["Policy unchanged. Revision 17."]);
  expect(await f.requests[0]?.json()).toEqual({ ...pair, revision: 17 });
});

it.each([
  { status: 409, error: "conflict", message: "revision conflict" },
  { status: 400, error: "model_unavailable", message: "Model unavailable" },
  {
    status: 400,
    error: "invalid_request",
    message: "Invalid administrator request",
  },
  { status: 404, error: "not_found", message: "route unavailable" },
  { status: 502, error: "outcome_unknown", message: "unconfirmed" },
  { status: 200, error: "bad reply", message: "unconfirmed" },
])(
  "does not retry, refresh a revision or disclose server details on $error",
  async ({ status, error, message }) => {
    const f = adminFixture();
    await f.signed();
    f.replies.push(
      Response.json({ error, detail: f.session }, { status }),
      Response.json({ revision: 18 })
    );
    const result = run(f.rt, set);
    await expect(result).rejects.toThrow(message);
    await expect(result).rejects.not.toThrow(f.session);
    expect(f.requests).toHaveLength(1);
    expect(f.notes).toEqual([]);
    expect(f.output).toEqual([]);
    expect(f.adminRequests.at(-1)?.url).toBe(
      "https://example.com/access/v1/logout"
    );
  }
);

it.each(["01", "-1", "9007199254740992", "2.0", "1e2", ""])(
  "validates revision %s before login",
  async (version) => {
    const f = adminFixture();
    await f.signed();
    await expect(run(f.rt, [...set.slice(0, -1), version])).rejects.toThrow(
      "revision"
    );
    expect(f.adminRequests).toHaveLength(0);
  }
);

it.each([
  "",
  "*",
  " space",
  "trailing ",
  "a b",
  "a\tb",
  "a\u007Fb",
  "a".repeat(257),
  `${"a".repeat(255)}🚲`,
])("rejects invalid provider %s before sign-in", async (name) => {
  const f = adminFixture();
  await expect(
    run(f.rt, [...models, "set", name, model, "enable", "--revision", "0"])
  ).rejects.toThrow("revision");
  expect(f.adminRequests).toEqual([]);
});

it.each(["a", "a".repeat(256), `${"a".repeat(254)}🚲`])(
  "preserves the exact allowed name %s",
  async (name) => {
    const f = adminFixture();
    await f.signed();
    f.replies.push(Response.json({ revision: 1 }));
    await run(f.rt, [...models, "set", name, "*", "enable", "--revision", "0"]);
    expect(await f.requests[0]?.json()).toEqual({
      provider: name,
      model: "*",
      enabled: true,
      revision: 0,
    });
  }
);

it("does not display extra fields, control characters or a partial catalog", async () => {
  const f = adminFixture();
  await f.signed();
  f.replies.push(
    Response.json({ revision: 1, models: [pair], validUntil: 999 }),
    Response.json({
      revision: 1,
      models: [pair, { ...pair, model: "unsafe\nname" }],
    }),
    Response.json({ revision: 1, models: [{ ...pair, model: f.session }] })
  );
  await expect(run(f.rt, models)).rejects.toThrow("Unexpected");
  await expect(run(f.rt, models)).rejects.toThrow("Unexpected");
  await expect(run(f.rt, models)).rejects.toThrow("Unexpected");
  expect(f.notes).toEqual([]);
});

it.each(["connected", "disconnected", "pending", "uncertain"])(
  "reads only current slot state %s, never starts sign-in",
  async (state) => {
    const f = adminFixture();
    await f.signed();
    f.replies.push(Response.json({ state }));
    await run(f.rt, slot);
    expect(f.requests.map((r) => new URL(r.url).pathname)).toEqual([
      "/pool/v1/sign-in/status",
    ]);
    expect(await f.requests[0]?.json()).toEqual({ account: "slot-a" });
    expect(f.notes[0]).toContain(`Account ${state}.`);
    expect(f.output).toEqual([]);
  }
);

it("never starts sign-in for a missing status target or malformed reply", async () => {
  const f = adminFixture();
  await f.signed();
  await expect(run(f.rt, slot.slice(0, -1))).rejects.toThrow("Use pools admin");
  expect(f.adminRequests).toEqual([]);
  f.replies.push(Response.json({ state: "connected", address: f.session }));
  await expect(run(f.rt, slot)).rejects.toThrow("Unexpected");
  expect(f.notes).toEqual([]);
  expect(f.requests).toHaveLength(1);
});
