// The minutes of a pool as the capture stores them.
import assert from "node:assert/strict";

import { openCapture } from "../../src/capture-format.ts";
import { decodeCapture, encodeCapture } from "../../src/capture-layout.ts";
import type { LayoutCache } from "../../src/capture-layout.ts";
import { ranks } from "../../src/reading-order.ts";
import type { Route } from "../claude-data.ts";
import type { Config } from "./config.ts";
import { MIN, WHOLE, item, needs } from "./model.ts";
import type { Request, Row, Spec, Stored } from "./model.ts";
import type { Layout } from "./work.ts";

// A finished request takes its booking off its own limits until a reading covers
// it. One that runs is only reserved.
const bookings = (
  cfg: Config,
  specs: readonly Spec[],
  requests: readonly Request[]
) => {
  const byAnswers = cfg.figures === "answers";
  const ahead = (byAnswers ? 3 : 1) * MIN;
  let done = 0;
  return (seen: number, at: number) => {
    while ((requests[done]?.at ?? Infinity) < seen) {
      done += 1;
    }
    const off = specs.map(() => 0);
    const reserved = specs.map(() => 0);
    let streams = 0;
    for (let k = done; (requests[k]?.at ?? Infinity) <= at + ahead; k += 1) {
      const r = item(requests, k);
      const over = r.at <= at;
      if (byAnswers && !over && r.from > at) {
        continue;
      }
      streams += over ? 0 : 1;
      const into = over ? off : reserved;
      for (const [n, s] of specs.entries()) {
        into[n] = item(into, n) + (needs(r, s) ? cfg.booked : 0);
      }
    }
    return { off, reserved, streams: Math.min(7, streams) };
  };
};

interface Slot {
  readonly held: boolean;
  readonly row: Row;
}
const letterOf = ({ held, row }: Slot) => {
  if (row.kind === "ok") {
    return held ? "h" : "o";
  }
  return row.kind === "away" ? "a" : "x";
};

const routesOf = ({ models, specs }: Layout, slots: readonly Slot[]): Route[] =>
  slots.flatMap(({ held, row }, a) =>
    models.map(([model]): Route => {
      const ok = row.kind === "ok";
      const away = row.kind === "away";
      return {
        account: `slot-${a}`,
        billing: "quota",
        connected: !away,
        healthy: ok && !held,
        maxStreams: 8,
        model,
        observedAt: row.seen,
        provider: "claude",
        streams: 0,
        ...(!ok && !away && { unavailable: true as const }),
        windows: (ok ? row.windows : []).map((w, k) => {
          const { length, name } = item(item(specs, a), k);
          return {
            bucket: `slot-${a}-${name}`,
            cadence: "fixed",
            claudeWindow: name,
            kind: "quota",
            limit: WHOLE,
            observedAt: row.seen,
            periodMs: length,
            remaining: w.left,
            reserved: 0,
            resetAt: w.resetAt,
            shared: false,
            unit: "basis_points",
          };
        }),
      };
    })
  );

export const captureAll = (
  cfg: Config,
  layout: Layout,
  requests: readonly Request[],
  ats: readonly number[],
  stored: readonly Stored[],
  rests: (a: number, at: number) => boolean
) => {
  const cache: LayoutCache = new Map();
  const layouts = new Map<string, ReturnType<typeof layoutOf>>();
  const layoutOf = (at: number, slots: readonly Slot[]) => {
    const routes = routesOf(layout, slots);
    const raw = decodeCapture(encodeCapture({ at, regular: true, routes }));
    assert.ok("v" in raw);
    return { order: ranks(routes), raw };
  };
  const booked = layout.specs.map((specs, a) =>
    bookings(
      cfg,
      specs,
      requests.filter((r) => r.account === a)
    )
  );
  return ats.map((at, i) => {
    const slots = stored.map(({ rows }, a): Slot => {
      const row = item(rows, i);
      return { held: row.kind === "ok" && rests(a, at), row };
    });
    const key = slots.map(letterOf).join("");
    const { order, raw } = layouts.get(key) ?? layoutOf(at, slots);
    layouts.set(key, { order, raw });
    const times: { observedAt: number }[] = [];
    const values: number[] = [];
    for (const [a, { row }] of slots.entries()) {
      const { off, reserved, streams } = item(booked, a)(row.seen, at);
      times.push({ observedAt: row.seen });
      values.push(streams);
      for (const [k, w] of (row.kind === "ok" ? row.windows : []).entries()) {
        const left = Math.max(0, w.left - item(off, k));
        times.push({ observedAt: row.seen });
        values.push(left, Math.min(left, item(reserved, k)), w.resetAt ?? -1);
      }
    }
    return openCapture({ ...raw, at, routes: times, values }, order, cache);
  });
};
