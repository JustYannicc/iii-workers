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
  {
    status: 400,
    error: "model_unavailable",
    message:
      "Model unavailable. Check the provider and model in pools admin models --url <same-origin>",
  },
  {
    status: 400,
    error: "invalid_request",
    message: "Invalid administrator request",
  },
  { status: 404, error: "not_found", message: "unconfirmed" },
  { status: 502, error: "outcome_unknown", message: "unconfirmed" },
  {
    status: 503,
    error: "managed_unavailable",
    message: "Policy change was not applied",
  },
  { status: 200, error: "bad reply", message: "unconfirmed" },
])(
  "does not retry, refresh a revision or disclose server details on $error",
  async ({ status, error, message }) => {
    const f = adminFixture();
    await f.signed();
    f.replies.push(
      Response.json({ error }, { status }),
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

it.each([409, 503])(
  "withholds a refusal with extra fields on HTTP %i",
  async (status) => {
    const f = adminFixture();
    await f.signed();
    const error = status === 409 ? "conflict" : "managed_unavailable";
    f.replies.push(Response.json({ error, detail: f.session }, { status }));
    const result = run(f.rt, set);
    await expect(result).rejects.toThrow("unconfirmed");
    await expect(result).rejects.not.toThrow(f.session);
    expect(f.requests).toHaveLength(1);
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
  "a\u0080b",
  "a\u00A0b",
  "a\u0000b",
  "a".repeat(257),
  `${"a".repeat(255)}🚲`,
])("rejects invalid provider %s before sign-in", async (name) => {
  const f = adminFixture();
  await expect(
    run(f.rt, [...models, "set", name, model, "enable", "--revision", "0"])
  ).rejects.toThrow("revision");
  expect(f.adminRequests).toEqual([]);
});

it.each(["a", "Case/V1:beta+🦉", "a".repeat(256), `${"a".repeat(254)}🚲`])(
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

it.each([
  [
    "connected",
    /Status can't tell which provider account is connected\. .*account owner or start a new sign-in on the same gateway .*provider's consent page/u,
  ],
  ["disconnected", /pools sign-in <account> --url <same-origin>/u],
  ["pending", /Check status again on the same gateway in five minutes/u],
  ["uncertain", /pools admin disconnect <account>.*then pools sign-in/u],
])(
  "reads only current slot state %s, never starts sign-in",
  async (state, guidance) => {
    const f = adminFixture();
    await f.signed();
    f.replies.push(Response.json({ state }));
    await run(f.rt, slot);
    expect(f.requests.map((r) => new URL(r.url).pathname)).toEqual([
      "/pool/v1/sign-in/status",
    ]);
    expect(await f.requests[0]?.json()).toEqual({
      account: "slot-a",
      detail: true,
    });
    expect(f.notes[0]).toContain(`Account ${state}.`);
    expect(f.notes[0]).toMatch(guidance);
    expect(f.output).toEqual([]);
  }
);

it("says to leave an account alone whose sign-in waits for the store", async () => {
  const f = adminFixture();
  await f.signed();
  f.replies.push(Response.json({ state: "pending", reason: "secret_store" }));
  await run(f.rt, slot);
  expect(f.notes[0]).toMatch(/waiting for the secret store\. Do nothing/u);
  expect(f.notes[0]).toMatch(/Do not disconnect/u);
});

it("asks a gateway that does not know the detail once more without it", async () => {
  const f = adminFixture();
  await f.signed();
  f.replies.push(
    Response.json({ error: "invalid_request" }, { status: 400 }),
    Response.json({ state: "pending" })
  );
  await run(f.rt, slot);
  expect(
    await Promise.all(f.requests.map(async (r) => await r.json()))
  ).toEqual([{ account: "slot-a", detail: true }, { account: "slot-a" }]);
  expect(f.notes[0]).toContain("Account pending.");
});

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

it("preserves leading dashes after the option terminator", async () => {
  const f = adminFixture();
  await f.signed();
  f.replies.push(Response.json({ revision: 1 }));
  await run(f.rt, [
    ...models,
    "set",
    "--revision",
    "0",
    "--",
    "-provider",
    "--model",
    "enable",
  ]);
  expect(await f.requests[0]?.json()).toEqual({
    provider: "-provider",
    model: "--model",
    enabled: true,
    revision: 0,
  });
});

it.each(["a b", "x\u0080y", "name\n", "a".repeat(257)])(
  "refuses an invalid model before login (%s)",
  async (value) => {
    const f = adminFixture();
    await expect(
      run(f.rt, [...models, "set", "ok", value, "enable", "--revision", "1"])
    ).rejects.toThrow("revision");
    expect(f.adminRequests).toHaveLength(0);
  }
);

it("keeps policy recovery on an explicit origin even with another saved login", async () => {
  const f = adminFixture();
  await f.signed();
  const saved = await f.rt.vault.getPassword();
  const origin = "https://admin.example.org";
  f.replies.push(
    Response.json({ error: "conflict" }, { status: 409 }),
    Response.json({ revision: 19, models: [pair] })
  );
  await expect(run(f.rt, [...set, "--url", origin])).rejects.toThrow(
    "pools admin models --url <same-origin>"
  );
  await run(f.rt, [...models, "--url", origin]);
  expect(
    [...f.adminRequests, ...f.requests].every(
      (r) => new URL(r.url).origin === origin
    )
  ).toBe(true);
  expect(await f.rt.vault.getPassword()).toBe(saved);
});

it.each(["code", "state", "codeVerifier", "session"] as const)(
  "keeps a reflected administrator %s out of a catalog",
  async (reflect) => {
    const f = adminFixture({ reflect });
    await f.signed();
    await expect(run(f.rt, models)).rejects.toThrow("Unexpected");
    expect(f.requests).toHaveLength(1);
    expect(f.notes).toEqual([]);
    expect(f.output).toEqual([]);
    expect(f.adminRequests.at(-1)?.url).toBe(
      "https://example.com/access/v1/logout"
    );
  }
);

const disconnect = ["admin", "disconnect", "slot-a"];
// Repeating a disconnect is safe; signing in before it is confirmed is not.
const unconfirmedDisconnect =
  /Disconnect unconfirmed.*pools admin status.*pool_account_audit.*pool_admin_audit.*same disconnect is safe before any new sign-in.*Do not sign in again until.*disconnected by an administrator/u;
it("disconnects one slot with a fresh administrator session and no provider login", async () => {
  const f = adminFixture();
  await f.signed();
  f.replies.push(Response.json({ state: "disconnected" }));
  await run(f.rt, disconnect);
  expect(f.requests.map((req) => new URL(req.url).pathname)).toEqual([
    "/pool/v1/accounts/disconnect",
  ]);
  expect(await f.requests[0]?.json()).toEqual({ account: "slot-a" });
  expect(f.notes[0]).toMatch(/stored credential was cleared.*provider/u);
  expect(f.output).toEqual([]);
  expect(f.sessions).toHaveLength(1);
});

it.each([
  [
    200,
    { state: "disconnecting" },
    /Routing stopped\. The credential clear is unconfirmed.*to finish/u,
  ],
  [409, { error: "blocked" }, /No change/u],
  [502, { error: "outcome_unknown" }, unconfirmedDisconnect],
  [200, { state: "disconnected", extra: "ignored" }, unconfirmedDisconnect],
] as const)(
  "never retries an incomplete disconnect with HTTP %s",
  async (status, body, expected) => {
    const f = adminFixture();
    await f.signed();
    f.replies.push(Response.json(body, { status }));
    await expect(run(f.rt, disconnect)).rejects.toThrow(expected);
    expect(f.requests).toHaveLength(1);
    expect(f.notes).toEqual([]);
  }
);

it.each([
  ["admin", "disconnect"],
  [...disconnect, "slot-b"],
  ["admin", "disconnect", "*"],
  [...disconnect, "--revision", "1"],
])(
  "rejects a non-exact disconnect before authenticating (%s %s %s)",
  async (...args) => {
    const f = adminFixture();
    await expect(run(f.rt, args)).rejects.toThrow();
    expect(f.adminRequests).toEqual([]);
  }
);

it("distinguishes a deliberate disconnection from a broken login", async () => {
  const f = adminFixture();
  await f.signed();
  f.replies.push(
    Response.json({ state: "admin_disconnected" }),
    Response.json({ state: "disconnecting" })
  );
  await run(f.rt, slot);
  await run(f.rt, slot);
  expect(f.notes[0]).toMatch(/disconnected by an administrator/u);
  expect(f.notes[0]).not.toContain("sign-in");
  expect(f.notes[1]).toMatch(
    /Routing stopped\. The credential clear is unconfirmed/u
  );
});

it("says the same thing when the gateway never answers a disconnect", async () => {
  const f = adminFixture();
  await f.signed();
  // No reply queued: the request itself fails, as a dropped connection does.
  await expect(run(f.rt, disconnect)).rejects.toThrow(unconfirmedDisconnect);
  expect(f.requests).toHaveLength(1);
});
