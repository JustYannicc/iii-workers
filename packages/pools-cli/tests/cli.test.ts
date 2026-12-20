import {
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { Effect } from "effect";
import { expect, it } from "vitest";

import { run } from "../src/cli.ts";
import { configure, replaceExisting } from "../src/clients.ts";
import { fixture } from "./fixture.ts";

const origin = "https://example.com";
const login = ["login", "--url", origin];
const key = ["key", "--url", origin];
it("honors device polling delays and never prints the session", async () => {
  const f = fixture();
  f.replies.push(
    Response.json(f.start),
    Response.json({ error: "authorization_pending" }, { status: 400 }),
    Response.json({ error: "slow_down" }, { status: 400 }),
    Response.json(f.grant)
  );
  await run(f.rt, login);
  expect(f.delays).toEqual([2000, 2000, 7000]);
  expect(f.notes.join(" ")).toContain(f.start.userCode);
  expect(f.notes.join(" ")).not.toContain(f.deviceCode);
  expect(f.notes.join(" ")).not.toContain(f.session);
  expect(f.output).toEqual([]);
  expect(
    f.requests.every(
      (r) =>
        r.redirect === "error" &&
        r.credentials === "omit" &&
        !r.headers.has("authorization")
    )
  ).toBe(true);
  expect(await f.rt.vault.getPassword()).toBe(
    JSON.stringify({ origin, ...f.grant })
  );
  await expect(run(f.rt, login)).rejects.toThrow("Already");
});

it.each(["access_denied", "expired_token", "invalid_client"])(
  "stops at %s",
  async (reason) => {
    const f = fixture();
    f.replies.push(
      Response.json(f.start),
      Response.json({ error: reason }, { status: 400 })
    );
    await expect(run(f.rt, login)).rejects.toThrow();
    expect(await f.rt.vault.getPassword()).toBeNull();
    expect(f.requests).toHaveLength(2);
  }
);

it("revokes an unsaved session without exposing the keychain error", async () => {
  const f = fixture();
  f.replies.push(
    Response.json(f.start),
    Response.json(f.grant),
    Response.json({ revoked: true })
  );
  const vault = {
    ...f.rt.vault,
    setPassword: async () => {
      await Effect.runPromise(Effect.fail(f.session));
    },
  };
  await expect(run({ ...f.rt, vault }, login)).rejects.toThrow(
    "Session revoked"
  );
  expect(f.requests.at(-1)?.url).toBe(`${origin}/access/v1/logout`);
});

it("issues only an origin-bound short key by default and rotates on request", async () => {
  const f = fixture();
  await f.signed();
  await expect(run({ ...f.rt, tty: true }, key)).rejects.toThrow("terminal");
  await expect(
    run(f.rt, ["key", "--url", "https://example.net"])
  ).rejects.toThrow("differs");
  await expect(run(f.rt, [...key, "--url", origin])).rejects.toThrow();
  expect(f.requests).toHaveLength(0);
  f.replies.push(f.issued(), f.issued(), f.issued());
  await run(f.rt, key);
  await run(f.rt, ["rotate"]);
  expect(f.output).toEqual([f.modelKey]);
  await run(f.rt, ["rotate", "--static"]);
  expect(f.output).toEqual([f.modelKey, f.modelKey]);
  expect(f.requests.map((r) => r.url)).toEqual(
    ["issue", "rotate", "rotate"].map(
      (action) => `${origin}/access/v1/keys/${action}`
    )
  );
  expect(
    await Promise.all(f.requests.map(async (r) => await r.json()))
  ).toEqual([{ kind: "short" }, { kind: "short" }, { kind: "static" }]);
  expect(
    f.requests.every(
      (r) => r.headers.get("authorization") === `Bearer ${f.session}`
    )
  ).toBe(true);
  expect(f.notes.join(" ")).not.toContain(f.modelKey);
});

it("keeps the session for a retry until the gateway confirms revocation", async () => {
  const f = fixture();
  await f.signed();
  await expect(run(f.rt, ["logout"])).rejects.toThrow("unreachable");
  expect(await f.rt.vault.getPassword()).toContain(f.session);
  f.replies.push(Response.json({ revoked: true }));
  await run(f.rt, ["logout"]);
  expect(await f.rt.vault.getPassword()).toBeNull();
});

it.each([
  "http://example.com",
  "https://example.com?q",
  "https://user@example.com",
  "https://example.com/v1",
  "file:///example",
])("rejects untrusted origin %s", async (url) => {
  const f = fixture();
  await expect(run(f.rt, ["login", "--url", url])).rejects.toThrow("HTTPS");
  expect(f.requests).toHaveLength(0);
});

it("checks each provider once, keeping prompts and response bodies out of diagnostics", async () => {
  const f = fixture();
  await f.signed();
  f.replies.push(
    f.issued(),
    Response.json({
      data: [
        { id: "first", owned_by: "a" },
        { id: "second", owned_by: "a" },
        { id: "third", owned_by: "b" },
      ],
    }),
    Response.json({ choices: [{ message: { content: f.session } }] }),
    Response.json({ error: f.session }, { status: 429 })
  );
  await expect(run(f.rt, ["doctor"])).rejects.toThrow("quota");
  expect(f.notes.toSorted()).toEqual(["a OK", "b failed (HTTP 429)"]);
  expect(f.requests).toHaveLength(4);
  expect(
    f.requests
      .slice(1)
      .every((r) => r.headers.get("authorization") === `Bearer ${f.modelKey}`)
  ).toBe(true);
});

it.each([
  { status: 401, message: "member key" },
  { status: 404, message: "route unavailable" },
])(
  "stops doctor after HTTP $status without trying another route or provider",
  async ({ status, message }) => {
    const f = fixture();
    await f.signed();
    f.replies.push(
      f.issued(),
      Response.json({
        data: [
          { id: "first", owned_by: "a" },
          { id: "second", owned_by: "b" },
        ],
      }),
      Response.json({ error: f.session }, { status })
    );
    const result = run(f.rt, ["doctor"]);
    await expect(result).rejects.toThrow(message);
    await expect(result).rejects.not.toThrow(f.session);
    expect(f.requests).toHaveLength(3);
    expect(f.notes).toEqual([]);
    expect(f.output).toEqual([]);
  }
);

it("preserves independent client and MCP settings through configure and undo", () => {
  const { rt, home } = fixture();
  const codex = path.join(home, ".codex");
  mkdirSync(codex);
  const original = '[mcp_servers.personal]\ncommand = "sample"\n';
  writeFileSync(path.join(codex, "config.toml"), original);
  configure(rt, "codex", origin, false);
  const profile = path.join(codex, "pools.config.toml");
  expect(readFileSync(profile, "utf-8")).toContain(
    "[model_providers.pools.auth]"
  );
  configure(
    { ...rt, script: "/opt/new/pools.js", node: "/opt/new/node" },
    "codex",
    origin,
    true
  );
  expect(existsSync(profile)).toBe(false);
  expect(readFileSync(path.join(codex, "config.toml"), "utf-8")).toBe(original);
  configure(rt, "claude", origin, false);
  const settings = path.join(home, ".config", "pools", "claude.json");
  expect(JSON.parse(readFileSync(settings, "utf-8"))).toMatchObject({
    env: { ANTHROPIC_BASE_URL: origin },
  });
  expect(readFileSync(settings, "utf-8")).toContain("'key'");
  writeFileSync(settings, "{}");
  expect(() => configure(rt, "claude", origin, true)).toThrow("changed");
  expect(readFileSync(settings, "utf-8")).toBe("{}");
});

it("adds one T3 Code instance and preserves later MCP edits", () => {
  const { rt, home } = fixture();
  const dir = path.join(home, ".t3", "userdata");
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "settings.json");
  const initial = {
    providerInstances: { personal: { driver: "codex" } },
    mcpServers: { first: { command: "one" } },
  };
  writeFileSync(file, JSON.stringify(initial));
  configure(rt, "t3", origin, false);
  configure(rt, "t3", origin, false);
  const next = readFileSync(file, "utf-8");
  expect(JSON.parse(next)).toMatchObject({
    providerInstances: {
      pools: {
        driver: "codex",
        config: {
          setupMode: "existing",
        },
      },
    },
  });
  expect(next).toContain("model_providers.pools.auth.command");
  writeFileSync(file, next.replace('"one"', '"two"'));
  configure({ ...rt, script: "/opt/upgraded/pools.js" }, "t3", origin, true);
  expect(JSON.parse(readFileSync(file, "utf-8"))).toEqual({
    ...initial,
    mcpServers: { first: { command: "two" } },
  });
});

it("refuses symlinks and shell syntax in helper paths", () => {
  const { rt, home } = fixture();
  mkdirSync(path.join(home, ".codex"));
  symlinkSync(home, path.join(home, ".codex", "pools.config.toml"));
  expect(() => configure(rt, "codex", origin, false)).toThrow("changed");
  expect(() =>
    configure({ ...rt, script: "/tmp/a';echo unsafe" }, "claude", origin, false)
  ).toThrow("metacharacters");
});

it("can repeat logout after a keychain failure without needing a new session", async () => {
  const f = fixture();
  await f.signed();
  f.replies.push(
    Response.json({ revoked: true }),
    Response.json({ revoked: true })
  );
  const vault = {
    ...f.rt.vault,
    deleteCredential: async () =>
      await Effect.runPromise(Effect.fail(f.session)),
  };
  await expect(run({ ...f.rt, vault }, ["logout"])).rejects.toThrow(
    "Session revoked"
  );
  expect(await f.rt.vault.getPassword()).toContain(f.session);
  await run(f.rt, ["logout"]);
  expect(await f.rt.vault.getPassword()).toBeNull();
});
it("revokes on failed keychain read-back and allows cleanup", async () => {
  const f = fixture();
  const vault = {
    ...f.rt.vault,
    getPassword: async () => {
      if ((await f.rt.vault.getPassword()) !== null) {
        throw new Error(f.session);
      }
      return null;
    },
  };
  f.replies.push(
    Response.json(f.start),
    Response.json(f.grant),
    Response.json({ revoked: true }),
    Response.json({ revoked: true })
  );
  await expect(run({ ...f.rt, vault }, login)).rejects.toThrow(
    "Session revoked"
  );
  await run(f.rt, ["logout"]);
  expect(await f.rt.vault.getPassword()).toBeNull();
});
it("refuses edited instances, duplicate keys and private data in an invalid reply", async () => {
  const f = fixture();
  const dir = path.join(f.home, ".t3", "userdata");
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "settings.json");
  for (const raw of [
    '{"providerInstances":{"pools":{"driver":"other"}}}',
    '{"providerInstances":{},"providerInstances":{}}',
  ]) {
    writeFileSync(file, raw);
    expect(() => configure(f.rt, "t3", origin, false)).toThrow("changed");
    expect(readFileSync(file, "utf-8")).toBe(raw);
  }
  await f.signed();
  f.replies.push(
    Response.json({ key: f.session, expiresAt: 4000 }),
    new Response(f.session.repeat(3000))
  );
  await expect(run(f.rt, key)).rejects.toThrow("Unexpected");
  await expect(run(f.rt, key)).rejects.toThrow("invalid reply");
  expect(f.output).toEqual([]);
  expect(f.notes).toEqual([]);
});

it("restores a concurrent edit instead of deleting a changed file", () => {
  const { home } = fixture();
  const file = path.join(home, "settings.json");
  writeFileSync(file, '{"personal":true}');
  expect(() => {
    replaceExisting(file, "{}", undefined);
  }).toThrow("changed");
  expect(readFileSync(file, "utf-8")).toBe('{"personal":true}');
});

it.each([500, 502])(
  "stops after an uncertain credential write (HTTP %i)",
  async (status) => {
    await Promise.all(
      [key, ["rotate", "--static"], ["logout"]].map(async (args) => {
        const f = fixture();
        await f.signed();
        f.replies.push(
          Response.json(
            { error: "outcome_unknown", detail: f.session },
            { status }
          ),
          f.issued()
        );
        const attempt = run(f.rt, args);
        await expect(attempt).rejects.toThrow("audit log before retrying");
        await expect(attempt).rejects.not.toThrow(f.session);
        expect(f.requests).toHaveLength(1);
        expect(f.output).toEqual([]);
        expect(await f.rt.vault.getPassword()).toContain(f.session);
      })
    );
  }
);

it("does not poll again if device authorization may have created a session", async () => {
  const f = fixture();
  f.replies.push(
    Response.json(f.start),
    Response.json({ error: "outcome_unknown" }, { status: 500 }),
    Response.json(f.grant)
  );
  await expect(run(f.rt, login)).rejects.toThrow("audit log before retrying");
  expect(f.delays).toEqual([2000]);
  expect(f.requests).toHaveLength(2);
  expect(await f.rt.vault.getPassword()).toBeNull();
});

it("does not reissue a key after a lost reply or treat catalog reads as writes", async () => {
  const f = fixture();
  await f.signed();
  await expect(run(f.rt, ["rotate"])).rejects.toThrow(
    "audit log before retrying"
  );
  expect(f.requests).toHaveLength(1);
  f.replies.push(f.issued(), new Response(null, { status: 500 }));
  await expect(run(f.rt, ["doctor"])).rejects.toThrow(
    "Gateway request failed (HTTP 500)"
  );
  expect(f.requests).toHaveLength(3);
  expect(f.output).toEqual([]);
});

it("lists counter labels offline without login or client edits", async () => {
  const f = fixture();
  await run(f.rt, ["tools", "preview"]);
  expect(f.requests).toEqual([]);
  expect(f.output).toEqual([]);
  expect(f.notes.join(" ")).toContain("jira");
  expect(existsSync(path.join(f.home, ".config"))).toBe(false);
});
it("uses a separate tools grant and refuses an unconfigured upload", async () => {
  const f = fixture();
  await f.signed();
  f.replies.push(f.issued());
  await expect(run(f.rt, ["tools", "upload"])).rejects.toThrow("unavailable");
  expect(f.requests).toHaveLength(1);
  expect(await f.requests[0]?.json()).toEqual({ kind: "tools" });
  expect(f.output).toEqual([]);
});

it("obtains a new grant for each upload command and leaves storage untouched on issue failure", async () => {
  const f = fixture();
  await f.signed();
  const folder = path.join(f.home, ".config", "pools");
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    path.join(folder, "tools.json"),
    JSON.stringify({ enabled: true, origin, bindings: [] })
  );
  f.replies.push(
    Response.json({ error: "unavailable" }, { status: 503 }),
    f.issued(),
    f.issued()
  );
  const args = ["tools", "upload"];
  await expect(run(f.rt, args)).rejects.toThrow("HTTP 503");
  expect(f.requests).toHaveLength(1);
  expect(existsSync(path.join(folder, "counts"))).toBe(false);
  await run(f.rt, args);
  await run(f.rt, args);
  expect(f.requests.map((request) => new URL(request.url).pathname)).toEqual(
    Array.from({ length: 3 }, () => "/access/v1/keys/issue")
  );
  expect(f.notes).toEqual(["No pending counters.", "No pending counters."]);
  expect(f.output).toEqual([]);
});
