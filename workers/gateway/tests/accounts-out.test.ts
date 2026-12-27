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
  withRenewals,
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

const late = (
  position: number,
  reason: "lost" | "provider_busy",
  until = 7
) => ({
  position,
  provider: "claude",
  reason,
  until,
});
const told = (
  position: number,
  reason: "empty_limit" | "not_read" | "refused"
) => ({
  position,
  provider: "claude",
  reason,
});

test.each([
  ["one that was lost", [], [late(2, "lost")], [[2, "lost"]]],
  [
    "a late one whose access has ended",
    [],
    [late(2, "provider_busy")],
    [[2, "expired"]],
  ],
  ["a late one that still serves", [], [late(2, "provider_busy", 101)], []],
  [
    "a lost one before what its last look found",
    [told(2, "refused")],
    [late(2, "lost")],
    [[2, "lost"]],
  ],
  [
    "what the last look found before the end of its access",
    [told(2, "refused")],
    [late(2, "provider_busy")],
    [[2, "refused"]],
  ],
  [
    "the end of its access before an empty limit",
    [told(2, "empty_limit")],
    [late(2, "provider_busy")],
    [[2, "expired"]],
  ],
  [
    "the end of its access before a look without an answer",
    [told(2, "not_read")],
    [late(2, "provider_busy")],
    [[2, "expired"]],
  ],
  [
    "a look without an answer, while its access still lasts",
    [told(2, "not_read")],
    [late(2, "provider_busy", 101)],
    [[2, "not_read"]],
  ],
  [
    "each account by itself",
    [told(3, "empty_limit")],
    [late(2, "lost")],
    [
      [3, "empty_limit"],
      [2, "lost"],
    ],
  ],
] as const)("one reason for each account: %s", (_name, out, renewals, want) => {
  const rows = withRenewals(out, renewals, 100);
  assert.deepEqual(
    rows?.map(({ position, reason }) => [position, reason]),
    want
  );
  // A renewal's time says when the account was lost, not when that ends.
  assert.ok(rows?.every(({ until }) => until === undefined));
});

test("without the renewals nobody can say who is out", () => {
  for (const renewals of [null, undefined]) {
    assert.equal(withRenewals([told(2, "refused")], renewals, 100), null);
    assert.equal(withRenewals([], renewals, 100), null);
  }
  assert.equal(withRenewals(undefined, [late(2, "lost")], 100), undefined);
});

test("each word of the proxy for a lost sign-in is known here", () => {
  const source = readFileSync(
    new URL("../../../examples/cliproxy/trouble.go", import.meta.url),
    "utf-8"
  );
  const words = source
    .split("// Why an account has no working sign-in")[1]
    ?.split(")")[0]
    ?.matchAll(/[=] "(?<word>\w+)"/gu);
  const all = [...(words ?? [])].map(({ groups }) => groups?.word);
  assert.equal(all.length, 6);
  for (const word of all) {
    assert.deepEqual(read(`v1;one=${word}`), [
      { position: 1, provider: "codex", reason: word },
    ]);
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
