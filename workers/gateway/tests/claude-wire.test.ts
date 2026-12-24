import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

import { Redacted } from "effect";
import { validWindowReadings } from "pool-routing";
import { validUndatedLimits } from "pool-routing/claude-windows";
import { test } from "vitest";

import { proxyClient } from "../src/proxy/client.ts";
import { operatorBalanceCurrent } from "../src/team/checked-quota-sampling.ts";
import { draftInventory } from "../src/team/draft-inventory.ts";
import { agrees, decodeInventory } from "../src/team/operator-inventory.ts";
import { route, sonnet } from "./claude-routes.ts";

test("only a bounded preflight fingerprint reaches the private socket", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "quota-"));
  const socket = path.join(home, "proxy");
  const calls: string[][] = [];
  const proxy = createServer((req, res) => {
    req.resume();
    calls.push(
      req.rawHeaders.flatMap((h, i) =>
        i % 2 === 0 && h.startsWith("x-pool-")
          ? [h, req.rawHeaders[i + 1] ?? ""]
          : []
      )
    );
    res.writeHead(503, { "x-pool-claude-fallback": "private-marker" });
    res.end();
  });
  try {
    proxy.listen(socket);
    await once(proxy, "listening");
    const client = proxyClient(socket, randomBytes(32).toString("hex"));
    const ticket = {
      id: "test",
      provider: "claude",
      account: "a",
      model: "claude-sonnet-4-6",
    };
    const plain = [
      "x-pool-account",
      "a",
      "x-pool-model",
      ticket.model,
      "x-pool-provider",
      "claude",
    ];
    const proof = randomBytes(32).toString("hex");
    const send = async (value?: string) =>
      await client.dispatch(
        ticket,
        "/v1/messages",
        Buffer.from("{}"),
        undefined,
        value === undefined ? undefined : Redacted.make(value),
        () => true
      );
    await assert.rejects(
      client.dispatch(
        ticket,
        "/v1/messages",
        Buffer.from("{}"),
        undefined,
        Redacted.make(proof)
      )
    );
    await send();
    const reply = await send(proof);
    assert.equal(reply.headers.has("x-pool-claude-fallback"), false);
    assert.deepEqual(calls, [
      plain,
      [...plain, "x-pool-claude-fallback", proof],
    ]);
    await Promise.all(
      ["", proof.slice(1), `${proof}0`, `${proof}\n`, proof.repeat(128)].map(
        async (bad) => {
          await assert.rejects(
            send(bad),
            (error) => !String(error).includes(proof)
          );
        }
      )
    );
    assert.equal(calls.length, 2);
  } finally {
    proxy.closeAllConnections();
    proxy.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("inventory and snapshots require an explicit null on complete Claude counters", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "quota-"));
  const socket = path.join(home, "proxy");
  const slot = route(sonnet, "one", []);
  const windows = slot.windows.map((w) => ({ ...w, resetAt: null }));
  const valid = { ...slot, windows };
  const invalid = [
    { ...valid, provider: "codex" },
    { ...slot, windows: slot.windows.slice(0, 1) },
    { ...slot, windows: slot.windows.slice(1) },
    { ...valid, noSession: true },
    {
      ...slot,
      noSession: true,
      windows: slot.windows
        .slice(1)
        .map((w) => ({ ...w, resetAt: w.observedAt })),
    },
    { ...valid, noSession: true, windows: windows.slice(2) },
    { ...valid, noSession: false, windows: windows.slice(1) },
    { ...valid, windows: windows.slice(1) },
    ...[undefined, "", false].map((resetAt) => ({
      ...valid,
      windows: windows.map((w) => ({ ...w, resetAt })),
    })),
  ];
  const weekly = { ...valid, noSession: true, windows: windows.slice(1) };
  const inventory = [valid, weekly, ...invalid];
  const snapshots = [...inventory];
  const proxy = createServer((req, res) => {
    req.resume();
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify(
        req.url === "/snapshot"
          ? { inventory: [snapshots.shift()], capabilities: [] }
          : [inventory.shift()]
      )
    );
  });
  try {
    proxy.listen(socket);
    await once(proxy, "listening");
    const client = proxyClient(socket, randomBytes(32).toString("hex"));
    assert.deepEqual(await client.inventory(), [valid]);
    const read = async () =>
      await client.snapshot(AbortSignal.timeout(5000), 65_536);
    const snapshot = await read();
    assert.deepEqual(snapshot.inventory, [valid]);
    assert.deepEqual(await client.inventory(), [weekly]);
    const weeklySnapshot = await read();
    assert.deepEqual(weeklySnapshot.inventory, [weekly]);
    await Promise.all(
      invalid.flatMap(() => [
        assert.rejects(client.inventory()),
        assert.rejects(read()),
      ])
    );
    assert.equal(inventory.length + snapshots.length, 0);
  } finally {
    proxy.closeAllConnections();
    proxy.close();
    rmSync(home, { recursive: true, force: true });
  }
});

// A provider can date a week that has just begun moments past seven days. That
// may keep its own account out of use, never the rest of the pool.
test("a week that ends moments late leaves the other accounts usable", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "quota-"));
  const socket = path.join(home, "proxy");
  const full = route(sonnet, "one", []);
  const late = (row: Omit<typeof full, "quotaScope">, resetAt: number) => ({
    ...row,
    noSession: true as const,
    windows: row.windows
      .filter((w) => /-(?:seven_day|secondary)$/u.test(w.bucket))
      .map((w) => ({ ...w, resetAt })),
  });
  const end = full.observedAt + 604_800_000;
  const { quotaScope: _none, ...second } = route(sonnet, "two", []);
  const replies = [second, { ...codexRow(), account: "two" }].map((row) => [
    full,
    late(row, end + 1000),
  ]);
  const pending = [...replies];
  const proxy = createServer((req, res) => {
    req.resume();
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(pending.shift()));
  });
  try {
    proxy.listen(socket);
    await once(proxy, "listening");
    const client = proxyClient(socket, randomBytes(32).toString("hex"));
    assert.deepEqual(await client.inventory(), replies[0]);
    assert.deepEqual(await client.inventory(), replies[1]);
  } finally {
    proxy.closeAllConnections();
    proxy.close();
    rmSync(home, { recursive: true, force: true });
  }
  const input = { now: full.observedAt, maxAgeMs: 60_000 };
  for (const [, row] of replies) {
    assert.ok(row);
    const [week] = row.windows;
    assert.ok(week);
    assert.ok(!validWindowReadings(row, input));
    // Sampling takes the reading, as it does from an account with both limits.
    assert.ok(
      operatorBalanceCurrent(row, input.now, input.now, input.maxAgeMs)
    );
    assert.ok(
      validWindowReadings(
        { ...row, windows: [{ ...week, resetAt: end }] },
        input
      )
    );
  }
});

// The Codex reader names the week "secondary" in either position.
const codexRow = () => {
  const { quotaScope: _none, ...full } = route("gpt-5", "one", []);
  const [short, week] = full.windows;
  assert.ok(short && week);
  return {
    ...full,
    provider: "codex",
    windows: [
      { ...short, bucket: "one-primary" },
      { ...week, bucket: "one-secondary" },
    ],
  };
};

test("a Codex week without a short limit needs the reader's confirmation", () => {
  const both = codexRow();
  const [short, week] = both.windows;
  assert.ok(short && week);
  const only = { ...both, noSession: true as const, windows: [week] };
  assert.ok(validUndatedLimits(both));
  assert.ok(validUndatedLimits(only));
  assert.ok(validUndatedLimits({ ...both, windows: [] }));
  for (const bad of [
    { ...both, windows: [week] },
    { ...both, windows: [short] },
    { ...both, noSession: true as const },
    { ...only, windows: [] },
    { ...only, windows: [short] },
    { ...only, windows: [{ ...week, bucket: "one-primary" }] },
    { ...only, windows: [{ ...week, resetAt: null }] },
    { ...only, windows: [{ ...week, resetAt: week.observedAt }] },
    { ...only, windows: [{ ...week, periodMs: short.periodMs }] },
    { ...only, windows: [week, { ...week, bucket: "one-extra" }] },
    { ...only, provider: "lab" },
    { ...only, billing: "metered" as const },
  ]) {
    assert.ok(!validUndatedLimits(bad), JSON.stringify(bad));
  }
});

test("a draft pins the observed week without inventing a session limit", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "weekly-"));
  const socket = path.join(home, "proxy");
  const key = path.join(home, "key");
  const file = path.join(home, "accounts");
  const claude = { account: "one", provider: "claude" };
  let slot = claude;
  const full = route(sonnet, claude.account, []);
  const weeks = full.windows.slice(1, 3);
  const weekly = { ...full, noSession: true as const, windows: weeks };
  const codex = codexRow();
  const week = codex.windows.slice(1);
  const codexWeek = { ...codex, noSession: true as const, windows: week };
  const replies = [
    weekly,
    { ...full, windows: weeks },
    full,
    codexWeek,
    { ...codex, windows: week },
    codex,
  ];
  const proxy = createServer((req, res) => {
    req.resume();
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        inventory: [replies.shift()],
        capabilities: [
          {
            ...slot,
            method: "loopback",
            observedAt: Date.now(),
            status: "connected",
          },
        ],
      })
    );
  });
  try {
    writeFileSync(file, JSON.stringify([slot]));
    writeFileSync(key, randomBytes(32).toString("hex"), { mode: 0o600 });
    proxy.listen(socket);
    await once(proxy, "listening");
    const draft = async () => {
      const { text } = await draftInventory(
        {
          POOL_ACCOUNTS_FILE: file,
          POOL_PROXY_KEY_FILE: key,
          POOL_PROXY_SOCKET: socket,
          POOL_NAME: "example",
        },
        100,
        10_000
      );
      return decodeInventory(JSON.parse(text));
    };
    const value = await draft();
    const [entry] = value.accounts;
    assert.ok(!("unsupported" in entry));
    assert.deepEqual(entry.claudeWindows, ["seven_day", "seven_day_opus"]);
    assert.ok(agrees(value, [weekly], [], "draft"));
    assert.ok(!agrees(value, [full], [], "draft"));
    await assert.rejects(draft);
    const both = await draft();
    assert.ok(!agrees(both, [weekly], [], "draft"));

    slot = { ...claude, provider: "codex" };
    writeFileSync(file, JSON.stringify([slot]));
    const pinned = await draft();
    const [only] = pinned.accounts;
    assert.ok(!("unsupported" in only));
    assert.deepEqual(only.codexWindows, ["secondary"]);
    assert.ok(agrees(pinned, [codexWeek], [], "draft"));
    assert.ok(!agrees(pinned, [codex], [], "draft"));
    await assert.rejects(draft);
    // The usual pair needs no list, so earlier releases still read it.
    const pair = await draft();
    assert.ok(!("codexWindows" in pair.accounts[0]));
    assert.ok(agrees(pair, [codex], [], "draft"));
    assert.ok(!agrees(pair, [codexWeek], [], "draft"));
  } finally {
    proxy.closeAllConnections();
    proxy.close();
    rmSync(home, { recursive: true, force: true });
  }
});
