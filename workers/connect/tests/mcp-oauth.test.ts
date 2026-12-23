import assert from "node:assert/strict";

import { fingerprintOf } from "connect/testing";
import { Exit, Option } from "effect";
import { test } from "vitest";

import { mcpAccounts } from "../src/mcp-account-records.ts";
import { mcpAccountsListLive } from "../src/mcp-account-rows.ts";
import {
  mcpAccountsAddLive,
  mcpAccountsRemoveLive,
  mcpAccountsSignInLive,
} from "../src/mcp-accounts.ts";
import { declarationsOf, mcpWorld, refusalOf } from "./mcp-world.ts";

const url = "https://mcp.example.org/mcp";
const documentUrl = "https://client.example.org/app%20one.json";
const metadata = { client_metadata_url: documentUrl, scopes: ["user_read"] };
const reads = { scopes: ["user:org:read", "applications:read"] };
const account = { label: "work", service: "example" };
const server = "example-work";
const add = mcpAccountsAddLive.handler(account);
const again = mcpAccountsSignInLive.handler(account);

const declaration = (auth: {
  readonly client_metadata_url?: string;
  readonly scopes?: readonly string[];
}) => ({
  description: {
    api: { base_url: "https://mcp.example.org" },
    auth: { type: "mcp_client", url, ...auth },
    id: "example",
    name: "Example",
  },
  owner: "mcp-client",
});

const template = (auth: {
  scopes: string[];
  client_metadata_url?: string;
}) => ({
  entry: {
    auth: { type: "oauth" as const, ...auth },
    type: "http" as const,
    url,
  },
  prefix: "example-",
});

const managed = (auth: typeof reads | typeof metadata) => {
  const world = mcpWorld({
    deny: ["mcp::example-*::*"],
    entries: [declaration(auth)],
  });
  world.mcp.templates = [template(auth)];
  return world;
};

const withUser = new URL(documentUrl);
withUser.username = "reader";

test.each([
  "http://127.0.0.1/doc",
  "http://client.example.org/doc",
  "https://client.example.org/",
  "https://client.example.org/doc?",
  "https://client.example.org/doc?q=x",
  "https://client.example.org/doc#",
  "https://client.example.org/doc#id",
  withUser.href,
  "https://@client.example.org/doc",
  "https://client.example.org/a/../doc",
  "https://localhost/doc",
  " https://client.example.org/doc",
])(
  "the document must be an exact public HTTPS URL even with loopback enabled (%s)",
  (address) => {
    const row = declaration({ ...metadata, client_metadata_url: address });
    assert.equal(
      declarationsOf([row], true).entries[0]?.reason,
      "client_metadata_url_invalid"
    );
  }
);

test.each([
  { client_metadata_url: documentUrl },
  { scopes: [] },
  { scopes: [""] },
  { scopes: ["read", "read"] },
  { scopes: ["read write"] },
  { scopes: ["read\n"] },
  { scopes: ['read"'] },
  { scopes: ["read\\"] },
])("no implicit or ambiguous scopes for %j", (auth) => {
  assert.equal(
    declarationsOf([declaration(auth)]).entries[0]?.reason,
    "mcp_scopes_invalid"
  );
});

test.each([metadata, reads])(
  "validation, put, approval and a restart keep exactly %j",
  async (auth) => {
    const { mcp, run, declare } = managed(auth);
    const { entry } = template(auth);
    const added = await run(add);
    assert.ok(Exit.isSuccess(added), String(added));
    const params = new URL(added.value.authorize_url).searchParams;
    assert.deepEqual(params.getAll("scope"), [auth.scopes.join(" ")]);
    assert.deepEqual(
      params.getAll("client_id"),
      "client_metadata_url" in auth ? [documentUrl] : []
    );
    assert.deepEqual(mcp.servers.get(server)?.entry, entry);
    assert.deepEqual(mcp.approvals, [`${server} ${fingerprintOf(entry)}`]);
    declare([declaration(auth)]);
    assert.ok(Exit.isSuccess(await run(again)));
    const saved = await run(mcpAccounts.get(server));
    assert.ok(Exit.isSuccess(saved) && Option.isSome(saved.value));
    assert.deepEqual(saved.value.value.auth, entry.auth);
    assert.equal(saved.value.value.fingerprint, fingerprintOf(entry));
    assert.equal(mcp.approvals.length, 1);
  }
);

test("without templates only plain OAuth is available", async () => {
  const { mcp, run } = managed(reads);
  delete mcp.templates;
  assert.equal(refusalOf(await run(add)).code, "unsupported");
  assert.ok(!mcp.calls.includes("mcp-client::managed::put"));
});

test("a declaration and the exact prefix template must agree before adding or signing in", async () => {
  const { mcp, run } = managed(reads);
  const other = template({ scopes: reads.scopes.toReversed() });
  mcp.templates = [other];
  assert.equal(refusalOf(await run(add)).code, "changed");
  assert.ok(!mcp.calls.includes("mcp-client::managed::put"));
  mcp.templates = [template(reads)];
  assert.ok(Exit.isSuccess(await run(add)));
  mcp.calls.length = 0;
  mcp.templates = [other];
  assert.equal(refusalOf(await run(again)).code, "changed");
  assert.ok(!mcp.calls.includes("mcp-client::login::start"));
});

test.each([
  { ...metadata, client_metadata_url: "https://client.example.org/new.json" },
  { ...metadata, scopes: ["usage_read"] },
])(
  "changing the operator template requires a guarded new sign-in for %j",
  async (next) => {
    const { mcp, run, declare } = managed(metadata);
    assert.ok(Exit.isSuccess(await run(add)));
    const old = mcp.servers.get(server);
    assert.ok(old);
    old.state = "ready";
    declare([declaration(next)]);
    mcp.templates = [template(next)];
    const listed = await run(mcpAccountsListLive.handler({}));
    assert.ok(Exit.isSuccess(listed));
    assert.equal(listed.value.services[0]?.accounts[0]?.state, "sign_in_again");
    mcp.hooked = false;
    assert.equal(refusalOf(await run(again)).code, "guard_missing");
    assert.equal(mcp.servers.get(server), old);
    mcp.hooked = true;
    const replaced = await run(again);
    assert.ok(Exit.isSuccess(replaced), String(replaced));
    const kept = mcp.servers.get(server);
    assert.ok(kept);
    assert.notEqual(kept.fingerprint, old.fingerprint);
    assert.equal(kept.approved, kept.fingerprint);
    assert.equal(kept.state, "needs_login");
    assert.deepEqual(kept.entry, template(next).entry);
    declare([declaration(next)]);
    assert.ok(Exit.isSuccess(await run(again)));
    assert.equal(mcp.approvals.length, 2);
  }
);

test("a stale account can still be removed by its saved fingerprint", async () => {
  const { mcp, run } = managed(metadata);
  assert.ok(Exit.isSuccess(await run(add)));
  mcp.templates = [template(reads)];
  assert.ok(Exit.isSuccess(await run(mcpAccountsRemoveLive.handler(account))));
  assert.equal(mcp.servers.size, 0);
});

test("missing scopes on restart leave the old entry unusable", async () => {
  const { declare, mcp, run } = managed(metadata);
  assert.ok(Exit.isSuccess(await run(add)));
  declare([declaration({ client_metadata_url: documentUrl })]);
  mcp.calls.length = 0;
  assert.ok(Exit.isFailure(await run(again)));
  assert.ok(Exit.isFailure(await run(add)));
  assert.ok(!mcp.calls.some((id) => id.startsWith("mcp-client::")));
});

test("a restart between replacement and local storage recovers the new entry", async () => {
  const { declare, mcp, run } = managed(metadata);
  assert.ok(Exit.isSuccess(await run(add)));
  const next = declaration(reads);
  declare([next]);
  mcp.templates = [template(reads)];
  mcp.onPut = () => {
    mcp.breaks.set("mcp-client::managed::list", "down");
  };
  assert.equal(refusalOf(await run(again)).code, "cant_check");
  assert.equal(mcp.servers.get(server)?.state, "unapproved");
  assert.equal(mcp.approvals.length, 1);
  mcp.breaks.clear();
  delete mcp.onPut;
  declare([next]);
  assert.ok(Exit.isSuccess(await run(again)));
  assert.equal(mcp.approvals.length, 2);
  const saved = await run(mcpAccounts.get(server));
  assert.ok(Exit.isSuccess(saved) && Option.isSome(saved.value));
  assert.deepEqual(saved.value.value.auth, template(reads).entry.auth);
});

test("a template change during put stops approval", async () => {
  const { mcp, run } = managed(metadata);
  mcp.onPut = () => {
    mcp.templates = [template(reads)];
  };
  assert.equal(refusalOf(await run(add)).code, "changed");
  assert.deepEqual(mcp.approvals, []);
});

test("broader discovery leaves the request pinned and implicit offline access stops sign-in", async () => {
  const { mcp, run } = managed(reads);
  mcp.advertisedScopes = [
    ...reads.scopes,
    "emails:send",
    "applications:manage",
  ];
  const result = await run(add);
  assert.ok(Exit.isSuccess(result), String(result));
  assert.deepEqual(
    new URL(result.value.authorize_url).searchParams.getAll("scope"),
    [reads.scopes.join(" ")]
  );
  mcp.advertisedScopes = [...mcp.advertisedScopes, "offline_access"];
  assert.equal(refusalOf(await run(again)).code, "sign_in_unavailable");
  assert.deepEqual(mcp.servers.get(server)?.entry.auth.scopes, reads.scopes);
});

test("an explicit offline access scope survives discovery", async () => {
  const { mcp, run } = managed({ scopes: ["read", "offline_access"] });
  mcp.advertisedScopes = ["read", "write", "offline_access"];
  const added = await run(add);
  assert.ok(Exit.isSuccess(added));
  assert.deepEqual(
    new URL(added.value.authorize_url).searchParams.getAll("scope"),
    ["read offline_access"]
  );
});

test.each([
  "scope=user_read&client_id=other",
  "scope=user_read",
  "scope=user_read+write",
  "scope=user_read&scope=write",
  "client_id=other&scope=user_read",
  "",
])(
  "the page receives no link on a mismatched OAuth answer (%s)",
  async (query) => {
    const { mcp, run } = managed(metadata);
    const address = new URL("/authorize", url);
    address.search = query;
    if (query !== "scope=user_read") {
      address.searchParams.append("client_id", documentUrl);
    }
    mcp.authorizeUrl = address.href;
    assert.equal(refusalOf(await run(add)).code, "sign_in_unavailable");
  }
);

test("scope order is part of the fingerprint, object key order is not", () => {
  const { entry } = template(reads);
  assert.notEqual(
    fingerprintOf(entry),
    fingerprintOf(template({ scopes: reads.scopes.toReversed() }).entry)
  );
  assert.equal(
    fingerprintOf(entry),
    fingerprintOf({ ...entry, auth: { type: "oauth", scopes: reads.scopes } })
  );
});

test("the name the person gave outlives an entry replaced after a scope change", async () => {
  const { declare, mcp, run } = managed(metadata);
  assert.ok(Exit.isSuccess(await run(add)));
  const rename = (title: string) =>
    mcpAccounts.modify(server, (record) => Option.some({ ...record, title }));
  assert.ok(Exit.isSuccess(await run(rename("Office"))));
  declare([declaration(reads)]);
  mcp.templates = [template(reads)];
  assert.ok(Exit.isSuccess(await run(again)));
  const saved = await run(mcpAccounts.get(server));
  assert.ok(Exit.isSuccess(saved) && Option.isSome(saved.value));
  assert.equal(saved.value.value.title, "Office");
  assert.deepEqual(saved.value.value.auth, template(reads).entry.auth);
});
