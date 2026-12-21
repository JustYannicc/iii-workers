// An account an administrator disconnected on purpose stays declared and paid
// for, but it is out of capacity and out of every health judgement: one audit
// record, then quiet. A broken account still reads as disconnected.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { test } from "vitest";

import { pageStatus } from "../src/page-status.ts";
import type { Reading, RouteReading } from "../src/readings.ts";
import { StatusView } from "../src/report.ts";
import { forecast } from "../src/runway.ts";
import { history, now } from "./status-data.ts";

// The fixture's last reading is a minute after `now`; judge just after it.
const at = now + 120_000;

const withdrawn = (route: RouteReading): RouteReading => ({
  ...route,
  hold: { kind: "admin_disconnected" },
  connected: false,
  healthy: false,
  windows: [],
});
const broken = (route: RouteReading): RouteReading => ({
  ...route,
  connected: false,
  healthy: false,
  windows: [],
});

// The last reading only: what the collector records once the proxy answers.
const lastWith = (
  change: (route: RouteReading) => RouteReading | undefined
): readonly Reading[] =>
  history.map((row, index) =>
    index === history.length - 1
      ? {
          ...row,
          routes: row.routes.flatMap((route) => {
            const next = change(route);
            return next === undefined ? [] : [next];
          }),
        }
      : row
  );

const first = "alpha-account-canary-0";

test("one deliberately disconnected account leaves capacity as if it were not there", () => {
  const marked = forecast(
    "alpha",
    lastWith((r) => (r.account === first ? withdrawn(r) : r)),
    at
  );
  const absent = forecast(
    "alpha",
    lastWith((r) => (r.account === first ? undefined : r)),
    at
  );
  assert.equal(marked.withdrawn, "some");
  assert.equal(marked.healthy, 3);
  // Still declared and paid for.
  assert.equal(marked.paid, 4);
  assert.equal(absent.withdrawn, undefined);
  const { paid: _p, withdrawn: _w, ...rest } = marked;
  const { paid: _q, ...same } = absent;
  assert.deepEqual(rest, same);
});

test("every account deliberately disconnected reads disconnected without being stale", () => {
  const all = forecast(
    "beta",
    lastWith((r) => (r.provider === "beta" ? withdrawn(r) : r)),
    at
  );
  assert.equal(all.state, "disconnected");
  assert.equal(all.withdrawn, "all");
  assert.equal(all.healthy, 0);
  assert.equal(all.paid, 2);
  // A broken provider is the ordinary disconnected state, with no mark.
  const down = forecast(
    "beta",
    lastWith((r) => (r.provider === "beta" ? broken(r) : r)),
    at
  );
  assert.equal(down.state, "disconnected");
  assert.equal(down.withdrawn, undefined);
  // One deliberate, one broken: the broken one still counts as broken.
  const mixed = forecast(
    "beta",
    lastWith((r) => {
      if (r.provider !== "beta") {
        return r;
      }
      return r.account.endsWith("-0") ? withdrawn(r) : broken(r);
    }),
    at
  );
  assert.equal(mixed.state, "disconnected");
  assert.equal(mixed.withdrawn, "some");
});

test("the published view says a provider lost an account on purpose, never which or how many", () => {
  const view = pageStatus({
    now: at,
    history: lastWith((r) => (r.account === first ? withdrawn(r) : r)),
    incidents: [],
  });
  const decoded = Schema.decodeUnknownSync(StatusView)(view, {
    onExcessProperty: "error",
  });
  const alpha = decoded.providers.find((p) => p.provider === "alpha");
  const beta = decoded.providers.find((p) => p.provider === "beta");
  assert.equal(alpha?.adminDisconnected, true);
  assert.equal(alpha?.healthy, 3);
  assert.equal(beta?.adminDisconnected, undefined);
  assert.ok(!JSON.stringify(view).includes(first));
});
