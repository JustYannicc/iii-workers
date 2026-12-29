import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

import { Deferred, Effect, Fiber } from "effect";
import * as Schema from "effect/Schema";
import { afterEach, beforeEach, onTestFinished, test, vi } from "vitest";

import { accountsOut } from "../../gateway/src/proxy/accounts-out.ts";
import { proxyClient } from "../../gateway/src/proxy/client.ts";
import { leftOut } from "../../gateway/src/proxy/left-out.ts";
import { renewalTroubles } from "../../gateway/src/proxy/renewal-trouble.ts";
import { idleProbe } from "../../gateway/src/team/idle-probe.ts";
import { managedInventory } from "../../gateway/src/team/managed-recovery.ts";
import { WriterSignals } from "../../gateway/src/team/writer-signals.ts";
import { writerSignals } from "../src/signals.ts";

const json = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json))
);

// A closing writer gives its last files 200 ms and publishes nothing while the
// clock is behind. Here both stand still, so a slow machine loses no file.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
});
afterEach(() => {
  vi.useRealTimers();
});

test("accounts that cannot renew are published with the inventory that named them", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "renewals-"));
  onTestFinished(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const file = path.join(dir, "operator.json");
  const signals = writerSignals(file, { runSequence: 5, launchOrdinal: 2 });
  signals.generation(3);
  const accounts = [
    { position: 2, provider: "codex", reason: "provider_busy", until: 9 },
  ] as const;
  signals.renewals(accounts);
  signals.record("scheduled_inventory_available");
  await signals.close();
  const {
    observedAt,
    accounts: written,
    ...rest
  } = json(await readFile(`${file}.renewals`, "utf-8"));
  assert.deepEqual(written, accounts);
  const report = json(await readFile(file, "utf-8"));
  for (const [key, value] of Object.entries(rest)) {
    assert.deepEqual(value, report[key], key);
  }
  assert.ok(
    JSON.stringify(report.rows).includes(
      `"observedAt":${JSON.stringify(observedAt)}`
    )
  );
});

test("a failed inventory says nothing about renewals", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "renewals-"));
  onTestFinished(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const file = path.join(dir, "operator.json");
  const signals = writerSignals(file, { runSequence: 5, launchOrdinal: 2 });
  signals.generation(3);
  signals.renewals(undefined);
  signals.record("scheduled_inventory_unavailable");
  await signals.close();
  await assert.rejects(readFile(`${file}.renewals`));
});

test.each([
  ["cannot say who is out", null],
  ["has nobody out", []],
  ["has an older proxy", undefined],
] as const)(
  "a writer that %s never claims anything else",
  async (_who, accounts) => {
    const dir = await mkdtemp(path.join(tmpdir(), "accounts-out-"));
    onTestFinished(async () => {
      await rm(dir, { recursive: true, force: true });
    });
    const file = path.join(dir, "operator.json");
    const signals = writerSignals(file, { runSequence: 5, launchOrdinal: 2 });
    signals.generation(3);
    signals.accountsOut(accounts);
    signals.record("scheduled_inventory_available");
    await signals.close();
    const written = readFile(`${file}.accounts-out`, "utf-8");
    if (accounts === undefined) {
      await assert.rejects(written);
    } else {
      assert.deepEqual(json(await written).accounts, accounts);
    }
  }
);

test("the keys refused for too much at once are read anew with every private report", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "own-refusals-"));
  onTestFinished(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const file = path.join(dir, "operator.json");
  const signals = writerSignals(file, { runSequence: 5, launchOrdinal: 2 });
  const row = { at: 9, count: 3, credential: "of-a-person", since: 7 };
  let rows: readonly (typeof row)[] = [];
  signals.ownRefusals(() => rows);
  rows = [row];
  signals.generation(3);
  await signals.close();
  const written = json(await readFile(`${file}.own-refusals`, "utf-8"));
  const writer = json(await readFile(file, "utf-8"));
  assert.deepEqual(written.keys, [row]);
  assert.equal(written.sequence, writer.sequence);
  // Nobody is named in the report that other programs read too.
  assert.doesNotMatch(await readFile(file, "utf-8"), /of-a-person/u);
});

test.for([
  ["knows of no list", undefined],
  [
    "names a silent page",
    [
      {
        answered: true,
        counted: false,
        position: 2,
        provider: "claude",
        since: 7,
      },
    ],
  ],
] as const)(
  "a writer that %s says no more about usage pages",
  async ([, pages]) => {
    const dir = await mkdtemp(path.join(tmpdir(), "usage-pages-"));
    onTestFinished(async () => {
      await rm(dir, { recursive: true, force: true });
    });
    const file = path.join(dir, "operator.json");
    const signals = writerSignals(file, { runSequence: 5, launchOrdinal: 2 });
    signals.generation(3);
    signals.usagePages(pages);
    signals.record("scheduled_inventory_available");
    await signals.close();
    const written = readFile(`${file}.usage-pages`, "utf-8");
    if (pages === undefined) {
      await assert.rejects(written);
    } else {
      assert.deepEqual(json(await written).accounts, pages);
    }
  }
);

test("one word for each ChatGPT account ends up in a file of its own", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "answers-"));
  onTestFinished(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const file = path.join(dir, "operator.json");
  const signals = writerSignals(file, { runSequence: 5, launchOrdinal: 2 });
  signals.generation(3);
  const words = [
    { position: 1, provider: "codex", word: "proven" },
    { position: 4, provider: "codex", word: "workspace" },
  ] as const;
  signals.answers(words);
  signals.record("scheduled_inventory_available");
  await signals.close();
  const written = json(await readFile(`${file}.answers`, "utf-8"));
  assert.deepEqual(written.accounts, words);
});

test("a writer that cannot read its journal says so with the list's own file", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "renewals-"));
  onTestFinished(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const file = path.join(dir, "operator.json");
  const signals = writerSignals(file, { runSequence: 5, launchOrdinal: 2 });
  signals.generation(3);
  signals.renewals(null);
  signals.record("scheduled_inventory_available");
  await signals.close();
  const { accounts } = json(await readFile(`${file}.renewals`, "utf-8"));
  assert.equal(accounts, null);
});

test("what the proxy says of its accounts ends up in the operator report's files", async () => {
  // A socket's path has to be short.
  const dir = await mkdtemp("/tmp/renewals-");
  const socket = path.join(dir, "in");
  const file = path.join(dir, "operator.json");
  const slots = [
    { account: "first", inactive: false, provider: "claude", service: false },
    { account: "second", inactive: false, provider: "codex", service: false },
  ];
  const server = createServer((_request, response) => {
    // As the proxy spells it.
    response.setHeader("X-Pool-Renewals", "v1;second=lost,7");
    response.setHeader("X-Pool-Left-Out", "v1;first=extra_usage_enabled");
    response.setHeader(
      "X-Pool-Accounts-Out",
      "v1;second=empty_limit,9,estimated"
    );
    response.end(
      JSON.stringify(
        slots.map(({ account, provider }) => ({
          account,
          provider,
          aliases: [],
          billing: "quota",
          connected: true,
          healthy: true,
          maxStreams: 1,
          model: "test",
          observedAt: 1,
          restriction: null,
          windows: [],
        }))
      )
    );
  });
  onTestFinished(async () => {
    server.close();
    await rm(dir, { recursive: true, force: true });
  });
  server.listen(socket);
  await once(server, "listening");
  const signals = writerSignals(file, { runSequence: 5, launchOrdinal: 2 });
  signals.generation(3);
  await Effect.runPromise(
    Effect.gen(function* look() {
      const looked = yield* Deferred.make<string>();
      const { read } = managedInventory(
        proxyClient(socket, randomBytes(32).toString("hex"), slots),
        slots,
        Effect.void
      );
      const probe = yield* Effect.forkChild(
        idleProbe(
          {
            fresh: () => true,
            isStopped: () => false,
            run: (body) => body,
          },
          {
            read,
            accountsOut,
            leftOut,
            renewals: (routes) => Effect.succeed(renewalTroubles(routes)),
          },
          () => false,
          { healthy: true },
          new Set()
        ).pipe(
          Effect.provideService(WriterSignals, {
            ...signals,
            record: (code, usage) => {
              signals.record(code, usage);
              Deferred.doneUnsafe(looked, Effect.succeed(code));
            },
          })
        )
      );
      assert.equal(
        yield* Deferred.await(looked),
        "scheduled_inventory_available"
      );
      yield* Fiber.interrupt(probe);
    })
  );
  await signals.close();
  const { accounts } = json(await readFile(`${file}.renewals`, "utf-8"));
  assert.deepEqual(accounts, [
    { position: 2, provider: "codex", reason: "lost", until: 7 },
  ]);
  const out = json(await readFile(`${file}.left-out`, "utf-8"));
  assert.deepEqual(out.accounts, [
    { position: 1, provider: "claude", reason: "extra_usage_enabled" },
  ]);
  // Their made-up readings hold no limit, so nothing shows that any is left.
  assert.deepEqual(out.read, [
    { position: 1, provider: "claude", left: false },
    { position: 2, provider: "codex", left: false },
  ]);
  const report = json(await readFile(file, "utf-8"));
  assert.equal(out.sequence, report.sequence);
  const waiting = json(await readFile(`${file}.accounts-out`, "utf-8"));
  // Its lost sign-in comes before the limit it waits for.
  assert.deepEqual(waiting.accounts, [
    { position: 2, provider: "codex", reason: "lost" },
  ]);
  assert.equal(waiting.sequence, report.sequence);
});
