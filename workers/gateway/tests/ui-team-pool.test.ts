import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { Effect, Option, Schema, Stream } from "effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { fakeConsole, typedFailure } from "iii-effect-ui/testing";
import { createElement } from "react";
import type { ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { onTestFinished, test, vi } from "vitest";

import { TeamNotConfigured, teamPool } from "../src/team/panels-contract.ts";
import { formatMoment } from "../ui/src/pool/moments.ts";
import { READ_TIMEOUT_MS } from "../ui/src/team/fresh-read.ts";
import type { Panel } from "../ui/src/team/fresh-read.ts";
import { pool, POOL_REFRESH_MS } from "../ui/src/team/panels-state.ts";

type Status = typeof teamPool.output.Type;
type Read = Panel<Status>;
const ready = { protocol: 1, ready: true } as const;
const stopped = { protocol: 1, ready: false, reason: "stopped" } as const;

// The worker's test project has no JSX compiler. Load the page components through Vitest.
const { PoolStatusLine } = await vi.importActual<{
  PoolStatusLine: ComponentType<{ panel: Read; onRetry: () => void }>;
}>("../ui/src/team/pool-status.tsx");
const unexpectedRetry = () => {
  assert.fail("unexpected retry during render");
};
const draw = (panel: Read) =>
  renderToStaticMarkup(
    createElement(PoolStatusLine, { panel, onRetry: unexpectedRetry })
  );

test("personal mode keeps its original freshness line byte for byte and mounts no pool read", async () => {
  const { Freshness } = await vi.importActual<{
    Freshness: ComponentType<{
      failed: boolean;
      now: number;
      observedAt: string;
      onRetry: () => void;
      updating: boolean;
    }>;
  }>("../ui/src/freshness.tsx");
  const page = readFileSync(
    new URL("../ui/src/page.tsx", import.meta.url),
    "utf-8"
  );
  assert.equal(page.split("<PoolStatus").length, 2);
  assert.match(
    page,
    /page === "team" \? \(\s*<>\s*\{teamPanelsFor\(page\).includes\("pool"\) && <PoolStatus \/>\}/u
  );
  const observedAt = "2026-12-01T00:00:00Z";
  const html = renderToStaticMarkup(
    createElement(Freshness, {
      failed: false,
      now: Date.parse(observedAt),
      observedAt,
      onRetry: unexpectedRetry,
      updating: false,
    })
  );
  // The title is formatted in the reader's local time zone.
  assert.equal(
    html,
    `<p class="gateway-ui-freshness" title="Updated ${formatMoment(observedAt)}"><span>Updated just now</span></p>`
  );
});

test("only unambiguous readiness says ready, and each reason has plain words", () => {
  for (const [value, label] of [
    [ready, "Pool ready"],
    [{ protocol: 1, ready: false }, "Pool not ready"],
    [{ ...stopped, reason: "starting" }, "Pool not ready · Starting up"],
    [
      { ...stopped, reason: "access_unavailable" },
      "Pool not ready · Can’t check access",
    ],
    [
      { ...stopped, reason: "ledger_unavailable" },
      "Pool not ready · Can’t record usage",
    ],
    [{ ...stopped, reason: "draining" }, "Pool not ready · Shutting down"],
    [stopped, "Pool not ready · Stopped"],
  ] as const) {
    assert.equal(
      draw({ kind: "shown", value }),
      `<p class="gateway-ui-freshness"><span>${label}</span></p>`
    );
  }
  const failed = draw({ kind: "failed", timedOut: false });
  assert.match(failed, /Pool status unavailable.*Try again/u);
  assert.doesNotMatch(failed, /Pool ready/u);
  assert.equal(draw({ kind: "failed", timedOut: true }), failed);
  assert.equal(
    draw({ kind: "shown", value: { ...ready, reason: "stopped" } }),
    failed
  );
  assert.equal(draw({ kind: "reading" }), "");
  assert.equal(draw({ kind: "unavailable" }), "");
});

const initial = () => ready;
const tab = () => {
  let answer: () => Status | Promise<Status> = initial;
  const host = fakeConsole(async (id) => {
    assert.equal(id, teamPool.id);
    return await answer();
  });
  const registry = host.registry();
  onTestFinished(() => {
    registry.dispose();
  });
  registry.mount(pool.panel);
  return {
    registry,
    host,
    respond: (next: typeof answer) => {
      answer = next;
    },
    refresh: (next: typeof answer) => {
      answer = next;
      registry.set(pool.retry, undefined);
      assert.equal(draw(registry.get(pool.panel)), "");
    },
    settled: async () =>
      Option.getOrThrow(
        await Effect.runPromise(
          AtomRegistry.toStream(registry, pool.panel).pipe(
            Stream.filter((read) => read.kind !== "reading"),
            Stream.runHead
          )
        )
      ),
  };
};

test("failure or refusal clears readiness, retry reads again, and not configured hides the line", async () => {
  const { refresh, settled, host } = tab();
  assert.deepEqual(await settled(), { kind: "shown", value: ready });
  refresh(() => {
    throw new Error("refused");
  });
  assert.deepEqual(await settled(), { kind: "failed", timedOut: false });
  refresh(() => stopped);
  assert.deepEqual(await settled(), { kind: "shown", value: stopped });
  refresh(() => {
    throw typedFailure(
      teamPool.id,
      Schema.encodeSync(Schema.toCodecJson(teamPool.error ?? Schema.Never))(
        new TeamNotConfigured()
      )
    );
  });
  assert.deepEqual(await settled(), { kind: "unavailable" });
  assert.equal(host.calls.length, 4);
});

test("a late ready reply cannot replace a fresh retry", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const { refresh, settled, registry, host } = tab();
  assert.deepEqual(await settled(), { kind: "shown", value: ready });
  const late = Promise.withResolvers<Status>();
  refresh(async () => await late.promise);
  await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS);
  assert.deepEqual(registry.get(pool.panel), {
    kind: "failed",
    timedOut: true,
  });
  refresh(() => stopped);
  assert.deepEqual(await settled(), { kind: "shown", value: stopped });
  late.resolve(ready);
  await vi.advanceTimersByTimeAsync(0);
  assert.deepEqual(registry.get(pool.panel), { kind: "shown", value: stopped });
  assert.deepEqual(host.timeouts, [
    READ_TIMEOUT_MS,
    READ_TIMEOUT_MS,
    READ_TIMEOUT_MS,
  ]);
});

test("an open page rechecks readiness and stops on failure", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const { respond, settled, registry, host } = tab();
  assert.deepEqual(await settled(), { kind: "shown", value: ready });
  respond(() => stopped);
  await vi.advanceTimersByTimeAsync(POOL_REFRESH_MS);
  assert.deepEqual(registry.get(pool.panel), { kind: "shown", value: stopped });
  respond(() => {
    throw new Error("unavailable");
  });
  await vi.advanceTimersByTimeAsync(POOL_REFRESH_MS * 2);
  assert.deepEqual(registry.get(pool.panel), {
    kind: "failed",
    timedOut: false,
  });
  assert.equal(host.calls.length, 3);
});
