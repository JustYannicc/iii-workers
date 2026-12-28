import { withSlots } from "./capture-format.ts";
import type { Reading, RouteReading } from "./readings.ts";

interface Slot extends Pick<
  RouteReading,
  "account" | "billing" | "connected" | "healthy" | "provider"
> {
  readonly hold?: object | undefined;
  readonly unavailable?: boolean | undefined;
  readonly windows: readonly unknown[];
}

const nameOf = ({ account, provider }: Slot) =>
  JSON.stringify([provider, account]);

const refuses = (slot: Slot) =>
  slot.billing === "quota" &&
  slot.connected &&
  !slot.healthy &&
  slot.unavailable !== true &&
  slot.hold === undefined;

// One model that its account refuses says nothing about the others, so all of
// them have to wait.
const waitingIn = (slots: readonly Slot[]) =>
  new Set(
    [...Map.groupBy(slots, nameOf)].flatMap(([name, own]) =>
      own.every(refuses) && own.some((s) => s.windows.length > 0) ? [name] : []
    )
  );

const mark = <T extends Slot>(slots: readonly T[]): readonly T[] => {
  const waiting = waitingIn(slots);
  return waiting.size === 0
    ? slots
    : slots.map((s) =>
        waiting.has(nameOf(s))
          ? { ...s, healthy: true, waits: true as const }
          : s
      );
};

/** After a refusal an account takes no new request for a while. The capture
 * stores that as not healthy, although its use and its limits are read as
 * always. The plan needs both, so here it counts as healthy and carries a mark
 * instead. A disconnected, held or unread account has no limits stored. */
export const markWaiting = (rows: readonly Reading[]): readonly Reading[] =>
  withSlots(rows, mark);
