import { bridgeReadings } from "./bridged-readings.ts";
import { includesProvider } from "./capture-format.ts";
import { countsCodexLimits, undatedCodex } from "./codex-limits.ts";
import type { Reading } from "./readings.ts";

/** The recorded minutes as the plan reads them, and a later reuse of its dial.
 * A minute without any Codex account, such as a failed capture, says nothing
 * about how Codex is counted. */
export const planReadings = (recorded: readonly Reading[]) => {
  const own = recorded.filter((row) => includesProvider(row, "codex"));
  if (own.length === 0 || !own.every(countsCodexLimits)) {
    return {
      clocks: undefined,
      countsCodex: false,
      mayJoin: true,
      rows: bridgeReadings(recorded),
    };
  }
  const { clocks, mayJoin, rows } = undatedCodex(recorded);
  return {
    clocks,
    countsCodex: true,
    mayJoin,
    rows: bridgeReadings(rows, ["claude", "codex"]),
  };
};
