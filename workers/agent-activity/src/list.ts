import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { chats } from "./chats.ts";
import { InvalidWindow, list, SettingsNotReady } from "./contracts.ts";
import { github } from "./github.ts";
import { settings } from "./settings.ts";
import { waiting } from "./waiting.ts";

/** A time that names its zone, in Unix milliseconds; without one it would be read as this machine's. */
const parse = (text: string) =>
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/u.test(
    text
  )
    ? Date.parse(text)
    : Number.NaN;

export const listLive = implement(list, ({ from, to }) =>
  Effect.gen(function* activity() {
    const log = yield* EvlogLogger;
    if (!(yield* settings.loaded)) {
      return yield* new SettingsNotReady({});
    }
    const { maximumHours, github: scopes } = yield* settings.get;
    const window = { from: parse(from), to: parse(to) };
    const span = window.to - window.from;
    // Not a number compares false with everything.
    if (!(span > 0 && span <= maximumHours * 3_600_000 && window.from >= 0)) {
      return yield* new InvalidWindow({ maximumHours });
    }
    const parts = yield* Effect.all(
      [chats(window), waiting(window), github(scopes, window)],
      { concurrency: 3 }
    );
    const items = parts
      .flatMap((part) => part.items)
      .toSorted((a, b) => a.at - b.at || a.id.localeCompare(b.id))
      .map((item) => ({ ...item, at: new Date(item.at).toISOString() }));
    const coverage = parts.map((part) => part.coverage);
    log.set({ interval_ms: span, items: items.length, coverage });
    return { items, coverage };
  })
);
