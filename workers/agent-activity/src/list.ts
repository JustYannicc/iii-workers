import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { InvalidWindow, list, SettingsNotReady } from "./contracts.ts";
import type { Contribution, Window } from "./contracts.ts";
import { github } from "./github.ts";
import { settings } from "./settings.ts";
import { snapshot } from "./snapshots.ts";

const t3Activity = (_window: Window): Contribution => ({
  items: [],
  coverage: { source: "t3", status: "unknown", reason: "not_connected" },
});

export const listLive = implement(list, (window) =>
  Effect.gen(function* activity() {
    const log = yield* EvlogLogger;
    if (!(yield* settings.loaded)) {
      return yield* new SettingsNotReady({});
    }
    const { maximumHours, github: scopes } = yield* settings.get;
    const span = window.to - window.from;
    log.set({ interval_ms: span });
    if (span <= 0 || span > maximumHours * 3_600_000) {
      return yield* new InvalidWindow({ maximumHours });
    }
    const [stock, forge] = yield* Effect.all(
      [snapshot(window), github(scopes, window)],
      { concurrency: 2 }
    );
    const t3 = t3Activity(window);
    const coverage = [...stock.coverage, forge.coverage, t3.coverage];
    const unique = new Map(
      [...stock.items, ...forge.items, ...t3.items].map((item) => [
        item.id,
        item,
      ])
    );
    const items = [...unique.values()].toSorted(
      (a, b) => a.at - b.at || a.id.localeCompare(b.id)
    );
    log.set({ items: items.length, coverage });
    return { items, coverage };
  })
);
