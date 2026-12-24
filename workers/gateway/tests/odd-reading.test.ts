// One account's odd reading, through the real client over a socket. It may
// cost that account, never the others.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

import { Option, Schema } from "effect";
import type { Route } from "pool-routing";
import { onTestFinished, test } from "vitest";

import { proxyClient } from "../src/proxy/client.ts";
import { usageCheck, usageHeader } from "../src/proxy/usage-shape.ts";
import { reserve, reservationValid } from "../src/routing/reservations.ts";
import { inventoryValid, RoutingError } from "../src/routing/router.ts";
import type { State } from "../src/routing/store.ts";
import { operatorBalanceCurrent } from "../src/team/checked-quota-sampling.ts";
import { agrees, decodeInventory } from "../src/team/operator-inventory.ts";
import { completeInventory } from "../src/team/quota-sampling.ts";
import {
  age,
  now,
  options,
  opus,
  request,
  route,
  sonnet,
} from "./claude-routes.ts";

const session = 18_000_000;
const empty: State = {
  revision: 0,
  generation: 1,
  keyId: "",
  exclusions: [],
  active: [],
  settled: [],
  cooldowns: [],
  pins: [],
};

// An ordinary plan that has just started a session, with an unused Opus week.
const fresh = (account: string, late: number, model = sonnet): Route => {
  const full = route(model, account, []);
  return {
    ...full,
    windows: full.windows.map((w) => {
      if (w.bucket.endsWith("-five_hour")) {
        return { ...w, resetAt: now + session + late };
      }
      return w.bucket.endsWith("_opus") ? { ...w, resetAt: null } : w;
    }),
  };
};
const allDated = (account: string, late: number): Route => {
  const r = fresh(account, late);
  return {
    ...r,
    windows: r.windows.map((w) => ({
      ...w,
      resetAt: w.resetAt ?? now + 3_600_000,
    })),
  };
};
const codex = (account: string, late = 0): Route => {
  const full = route("gpt-5", account, []);
  return {
    ...full,
    provider: "codex",
    aliases: [],
    windows: full.windows.slice(0, 2).map((w, i) => ({
      ...w,
      bucket: `${account}-${i === 0 ? "primary" : "secondary"}`,
      resetAt: w.observedAt + w.periodMs + late,
    })),
  };
};

const readAccounts = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({ account: Schema.String, provider: Schema.String })
    )
  )
);
const clean = "v1;claude=checked;codex=checked";
const served = async (header: string | null = clean) => {
  const home = mkdtempSync(path.join(tmpdir(), "odd-"));
  const socket = path.join(home, "proxy");
  let reply = "[]";
  const proxy = createServer((req, res) => {
    req.resume();
    res.setHeader("content-type", "application/json");
    if (req.url === "/snapshot") {
      const accounts = new Map(
        Option.getOrElse(readAccounts(reply), () => []).map(
          (r) => [r.account, r.provider] as const
        )
      );
      const capabilities = [...accounts].map(([account, provider]) => ({
        account,
        provider,
        method: "loopback",
        status: "connected",
        observedAt: now,
      }));
      res.end(
        `{"inventory":${reply},"capabilities":${JSON.stringify(capabilities)}}`
      );
      return;
    }
    if (header !== null) {
      res.setHeader(usageHeader, header);
    }
    res.end(reply);
  });
  onTestFinished(() => {
    proxy.closeAllConnections();
    proxy.close();
    rmSync(home, { recursive: true, force: true });
  });
  proxy.listen(socket);
  await once(proxy, "listening");
  const client = proxyClient(socket, randomBytes(32).toString("hex"));
  return {
    inventory: async (rows: string) => {
      reply = rows;
      return await client.inventory();
    },
    accounting: async (rows: string) => {
      reply = rows;
      return await client.accounting();
    },
    snapshot: async (rows: string) => {
      reply = rows;
      return await client.snapshot(AbortSignal.timeout(5000), 1024 * 1024);
    },
  };
};

const usable = (routes: readonly Route[], account: string) => {
  const own = routes.filter((r) => r.account === account);
  assert.ok(own.length > 0);
  assert.ok(
    inventoryValid(
      routes.filter((r) => r.provider === own[0]?.provider),
      now,
      age,
      new Set()
    )
  );
  return own.every(
    (r) =>
      !(reserve(options, empty, now, [r], request, 1) instanceof RoutingError)
  );
};

const blank = (r: Route): Route => ({
  account: r.account,
  aliases: r.aliases,
  billing: r.billing,
  maxStreams: r.maxStreams,
  model: r.model,
  provider: r.provider,
  restriction: r.restriction,
  connected: true,
  healthy: false,
  observedAt: 0,
  windows: [],
});

const weekly = (account: string, late: number): Route => {
  const r = route(sonnet, account, []);
  return {
    ...r,
    noSession: true,
    windows: r.windows
      .filter((w) => w.bucket.endsWith("-seven_day"))
      .map((w) => ({ ...w, resetAt: now + w.periodMs + late })),
  };
};

test.each([0, 1, 30_000, 60_000])(
  "a reset %i ms late is usable on every plan",
  async (late) => {
    const proxy = await served();
    const rows = [
      fresh("undated", late),
      allDated("dated", late),
      weekly("weekly", late),
      codex("other", late),
      route(sonnet, "healthy", []),
    ];
    const got = await proxy.inventory(JSON.stringify(rows));
    assert.deepEqual(got, rows);
    assert.deepEqual(usageCheck(got)?.codes, []);
    for (const { account } of rows) {
      assert.ok(usable(got, account), account);
    }
    assert.ok(got.every((r) => operatorBalanceCurrent(r, now, now, age)));
  }
);

const change = (
  r: Route,
  first: Readonly<Record<string, number | string>>
) => ({
  ...r,
  windows: r.windows.map((w, i) => (i === 0 ? { ...w, ...first } : w)),
});
const one = fresh("one", 0);

test.each([
  ["a reset over a minute late", fresh("one", 60_001)],
  ["the same with every limit dated", allDated("one", 60_001)],
  ["the same without a five-hour limit", weekly("one", 60_001)],
  ["a reset in the past", change(one, { resetAt: now })],
  ["a missing week", { ...one, windows: one.windows.slice(0, 1) }],
  [
    "a balance over its limit",
    change(allDated("one", 0), { remaining: 10_001 }),
  ],
  ["a negative balance", change(allDated("one", 0), { remaining: -1 })],
  ["a balance in words", change(one, { remaining: "private-value" })],
  ["an unknown unit", change(one, { unit: "private-value" })],
  ["no limits field", { ...one, windows: undefined }],
  ["limits that are no list", { ...one, windows: "private-value" }],
  ["no observation time", { ...one, observedAt: null }],
  ["a health in words", { ...one, healthy: "private-value" }],
])("%s costs that account alone", async (_name, bad) => {
  const proxy = await served();
  // Another model of the same account cannot vouch for it.
  const twin = { ...bad, model: opus };
  const healthy = [fresh("two", 0), codex("three")];
  const rows = [bad, twin, ...healthy];
  const got = await proxy.inventory(JSON.stringify(rows));
  assert.deepEqual(got, [
    blank(one),
    { ...blank(one), model: opus },
    ...healthy,
  ]);
  assert.ok(!usable(got, "one"));
  assert.ok(usable(got, "two") && usable(got, "three"));
  assert.deepEqual(usageCheck(got), {
    checked: ["codex"],
    codes: ["claude_invalid_usage"],
  });

  // History keeps the others' balances and says this one was unreadable.
  const reply = await proxy.snapshot(JSON.stringify(rows));
  assert.deepEqual(reply.inventory, got);
  assert.deepEqual(
    reply.capabilities.map((c) => [c.account, c.status]),
    [
      ["one", "unknown_quota"],
      ["two", "connected"],
      ["three", "connected"],
    ]
  );
  const slots = [...Map.groupBy(rows, (r) => r.account)].map(
    ([account, models]) => {
      const own = [one, ...healthy].find((r) => r.account === account);
      assert.ok(own);
      return {
        account,
        provider: own.provider,
        method: "loopback" as const,
        binding: { billing: "quota" as const, shared: false },
        models: models.map((r) => ({
          model: r.model,
          billing: "quota" as const,
          eligible: true,
          buckets: own.windows.map((w) => w.bucket),
        })),
      };
    }
  );
  assert.ok(
    completeInventory(
      slots,
      reply.inventory,
      reply.capabilities,
      reply.inventory
    )
  );
  const declared = decodeInventory({
    schema: "pool-expected-inventory-v1",
    pool: "test",
    validFrom: now,
    validUntil: now + 600_000,
    accounts: slots.map(({ account, provider, models }) => ({
      account,
      provider,
      service: false,
      inactive: false,
      models: models.map(({ model }) => ({ model, restricted: false })),
      shared: false,
      bucket: account,
      ...(provider === "claude" && {
        claudeWindows: one.windows.map((w) => w.bucket.slice("one-".length)),
      }),
    })),
  });
  assert.ok(agrees(declared, reply.inventory, reply.capabilities));
  assert.ok(!JSON.stringify([got, usageCheck(got), reply]).includes("private"));
});

test("a turn held on an account is not sent once its reading is refused", async () => {
  const proxy = await served();
  const held = reserve(options, empty, now, [one], request, 1);
  assert.ok(!(held instanceof RoutingError));
  const [hold] = held.state.active;
  assert.ok(hold);
  const [before] = await proxy.inventory(
    JSON.stringify([one, fresh("two", 0)])
  );
  assert.ok(before && reservationValid(before, hold, held.state, now, age));
  const [after] = await proxy.inventory(
    JSON.stringify([fresh("one", 60_001), fresh("two", 0)])
  );
  assert.ok(after && !reservationValid(after, hold, held.state, now, age));
});

const shared = (r: Route): Route => ({
  ...r,
  windows: r.windows.map((w) => ({
    ...w,
    bucket: w.bucket.replace(/^[a-z]+-/u, "joint-"),
    shared: true,
  })),
});

test("keys that share the refused balance go with it, and no others", async () => {
  const proxy = await served();
  const other = {
    ...fresh("three", 0),
    windows: fresh("three", 0).windows.map((w) => ({ ...w, shared: true })),
  };
  const late = [
    shared(fresh("one", 60_001)),
    shared(fresh("two", 60_001)),
    other,
  ];
  const got = await proxy.inventory(JSON.stringify(late));
  assert.deepEqual(
    got.map((r) => r.healthy),
    [false, false, true]
  );
  // Naming the refused balance is enough, whatever else the row claims.
  const claimed = await proxy.inventory(
    JSON.stringify([
      { ...shared(one), observedAt: null },
      {
        ...shared(fresh("two", 0)),
        windows: shared(one).windows.map((w) => ({ ...w, shared: false })),
      },
      other,
    ])
  );
  assert.deepEqual(
    claimed.map((r) => r.healthy),
    [false, false, true]
  );
  // A row that cannot name its balance confirms no shared one.
  const unnamed = await proxy.inventory(
    JSON.stringify([
      { ...shared(one), windows: null },
      shared(fresh("two", 0)),
      other,
      fresh("four", 0),
    ])
  );
  assert.deepEqual(
    unnamed.map((r) => r.healthy),
    [false, false, false, true]
  );
});

test.each([1, 60_000])(
  "an account %i ms late can still be the last resort",
  async (late) => {
    const proxy = await served();
    const r = fresh("one", late);
    const spent = {
      ...r,
      windows: r.windows.map((w) =>
        w.bucket.endsWith("_opus") ? { ...w, remaining: 0 } : w
      ),
    };
    const got = await proxy.inventory(JSON.stringify([spent]));
    const held = reserve(options, empty, now, got, request, 1);
    assert.ok(!(held instanceof RoutingError));
    assert.ok(held.state.active[0]?.lastResort);
  }
);

const bad = fresh("one", 60_001);
const good = fresh("two", 0);
test.each([
  ["no list", { inventory: [good] }],
  ["null", null],
  ["a row without an account", [good, { ...bad, account: undefined }]],
  ["a row that is no object", [good, "private-value"]],
  ["an unreadable restriction", [good, { ...bad, restriction: "none" }]],
  ["an unknown billing", [good, { ...bad, billing: "free" }]],
  ["unreadable aliases", [good, { ...bad, aliases: null }]],
  ["no stream limit", [good, { ...bad, maxStreams: "2" }]],
  [
    "two rows that disagree about one account",
    [good, bad, { ...fresh("one", 0), model: opus }],
  ],
  ["not one usable row", [bad, fresh("two", 60_001)]],
])("%s still refuses the whole list", async (_name, rows) => {
  const proxy = await served();
  await assert.rejects(proxy.inventory(JSON.stringify(rows)));
  await assert.rejects(proxy.snapshot(JSON.stringify(rows)));
});

test("the recovery check accepts no unusable row", async () => {
  const proxy = await served();
  assert.deepEqual(await proxy.accounting(JSON.stringify([good])), [good]);
  await assert.rejects(proxy.accounting(JSON.stringify([good, bad])));
});

test.each([
  [
    "v1;claude=checked,unknown_field;codex=unchecked",
    [],
    ["claude_unknown_field", "claude_invalid_usage"],
  ],
  [
    "v1;claude=unchecked,invalid_usage;codex=checked",
    ["codex"],
    ["claude_invalid_usage"],
  ],
  ["broken", [], ["invalid_header"]],
  [undefined, [], ["claude_invalid_usage"]],
])(
  "the report joins the proxy's own warnings %s",
  async (header, checked, codes) => {
    const proxy = await served(header ?? null);
    assert.deepEqual(
      usageCheck(await proxy.inventory(JSON.stringify([bad, good]))),
      {
        checked,
        codes,
      }
    );
  }
);
