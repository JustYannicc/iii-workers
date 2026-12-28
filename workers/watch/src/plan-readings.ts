import { bridgeReadings } from "./bridged-readings.ts";
import { includesProvider } from "./capture-format.ts";
import { countsCodexLimits, undatedCodex } from "./codex-limits.ts";
import type { Reading } from "./readings.ts";
import { markWaiting } from "./waiting-accounts.ts";

/** The recorded minutes as the plan reads them, and a later reuse of its dial.
 * A minute without any Codex account, such as a failed capture, says nothing
 * about how Codex is counted. `counted` names the providers whose limits the plan
 * counts one by one, and whose waits it understands. In `newest` an account that
 * waits is still not healthy. */
export const planReadings = (recorded: readonly Reading[]) => {
  const own = recorded.filter((row) => includesProvider(row, "codex"));
  if (own.length === 0 || !own.every(countsCodexLimits)) {
    const counted = ["claude"];
    const bridged = bridgeReadings(recorded);
    return {
      clocks: undefined,
      counted,
      countsCodex: false,
      newest: bridged.at(-1),
      rows: markWaiting(counted, bridged),
    };
  }
  const counted = ["claude", "codex"];
  const { clocks, rows } = undatedCodex(recorded);
  const bridged = bridgeReadings(rows, counted);
  return {
    clocks,
    counted,
    countsCodex: true,
    newest: bridged.at(-1),
    rows: markWaiting(counted, bridged),
  };
};
