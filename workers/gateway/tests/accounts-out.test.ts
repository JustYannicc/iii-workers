import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";

import type { Route } from "pool-routing";
import { onTestFinished, test } from "vitest";

import {
  accountsOut,
  accountsOutHeader,
  rememberAccountsOut,
} from "../src/proxy/accounts-out.ts";
import { proxyClient } from "../src/proxy/client.ts";

const slots = [
  { account: "one", provider: "codex" },
  { account: "two-b", provider: "claude" },
  { account: "three", provider: "claude" },
];
const read = (raw: string | null) => {
  const routes: Route[] = [];
  rememberAccountsOut(routes, raw, slots);
  return accountsOut(routes);
};

test("an account that waits for a limit is passed on by position, with what is known of its end", () => {
  assert.deepEqual(
    read(
      "v1;three=empty_limit,1790000000000,estimated;two-b=empty_limit,7,partly;one=empty_limit"
    ),
    [
      {
        position: 3,
        provider: "claude",
        reason: "empty_limit",
        until: 1_790_000_000_000,
        estimated: true,
      },
      {
        position: 2,
        provider: "claude",
        reason: "empty_limit",
        until: 7,
        partly: true,
      },
      { position: 1, provider: "codex", reason: "empty_limit" },
    ]
  );
});

test("a later proxy's reason and words never drop the list", () => {
  assert.deepEqual(
    read("v1;one=reason_from_later;two-b=empty_limit,7,word_from_later,0"),
    [
      { position: 1, provider: "codex", reason: "other" },
      { position: 2, provider: "claude", reason: "empty_limit", until: 7 },
    ]
  );
});

test("no account out is an answer, and no list is none", () => {
  assert.deepEqual(read("v1"), []);
  for (const raw of [
    null,
    "",
    "v2",
    "v1;",
    "v1;one",
    "v1;four=empty_limit",
    "v1;one=Private words",
    "v1;one=empty_limit;one=empty_limit",
  ]) {
    assert.equal(read(raw), undefined, String(raw));
  }
});

// Node refuses an answer with more than 16 KB of headers, and the inventory
// with it. The proxy keeps its lists below its own limit, read from its source.
test("the longest lists the proxy sends still bring the inventory", async () => {
  const source = readFileSync(
    new URL("../../../examples/cliproxy/usage_signals.go", import.meta.url),
    "utf-8"
  );
  const most = Number(
    /const headersAtMost = (?<most>\d+)/u.exec(source)?.groups?.most
  );
  assert.ok(most > 0);
  const dir = mkdtempSync("/tmp/accounts-out-");
  const many = Array.from({ length: 100 }, (_, index) => ({
    account: `a${String(index).padStart(47, "0")}`,
    provider: "claude",
  }));
  const list = `v1;${many
    .map(
      ({ account }) => `${account}=empty_limit,1790000000000,estimated,partly`
    )
    .join(";")}`;
  let filler = most - accountsOutHeader.length - list.length;
  const server = createServer((_request, response) => {
    // As the proxy's own answer has them.
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Content-Type", "application/json");
    response.setHeader("X-Pool-Accounts-Out", list);
    response.setHeader("X-Other", "x".repeat(filler - "X-Other".length));
    response.end("[]");
  });
  onTestFinished(() => {
    server.close();
    rmSync(dir, { force: true, recursive: true });
  });
  server.listen(`${dir}/in`);
  await once(server, "listening");
  const client = proxyClient(
    `${dir}/in`,
    randomBytes(32).toString("hex"),
    many
  );
  const named = accountsOut(await client.inventory());
  assert.equal(named?.length, 100);
  assert.deepEqual(named[99], {
    position: 100,
    provider: "claude",
    reason: "empty_limit",
    until: 1_790_000_000_000,
    estimated: true,
    partly: true,
  });
  filler += 16_384 - most;
  await assert.rejects(client.inventory());
});
