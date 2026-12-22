import { forecastLimit } from "./forecast-size.ts";
import { DEFAULT_MAX_SAMPLE_GAP_MS } from "./readings.ts";

export const planBudgetMs = 25_000;
// At 94 windows the monitor took up to 13.33 s and gauges 14.78 s.
// At 108, a 14.59 s plan accompanied a 16.93 s page. Allow one spike.
const sustained = planBudgetMs * 0.6;
// Earlier 22–24.53 s plans accompanied page timeouts. Leave 2.5 s
// before even an equally expensive page would hit its 20 s deadline.
const severe = planBudgetMs * 0.7;
// Fast 108-window runs took 8.87–10.09 s. Require repeatable margin.
const clear = planBudgetMs * 0.5;
const minute = 60_000;
const history = 3;

export interface PlanTiming {
  readonly elapsed: number;
  readonly ready: boolean;
  readonly deadline: boolean;
}

interface Inventory {
  readonly capture: number | null;
  readonly windows: number;
  readonly complete: boolean;
  readonly storage: boolean;
}

interface Observation {
  readonly at: number;
  readonly windows: number;
  readonly ready: boolean;
  readonly elapsed: number;
  readonly slow: number;
}

const needsTiming = (windows: number, proven: number) =>
  windows > proven && forecastLimit(windows) === undefined;

const observation = (
  at: number,
  inventory: Inventory | undefined,
  timing: PlanTiming
) => ({
  at,
  windows: inventory?.windows ?? 0,
  ready: inventory?.complete === true && timing.ready && !timing.deadline,
  elapsed: timing.elapsed,
  slow: !timing.deadline && timing.elapsed >= sustained ? timing.elapsed : 0,
});

const sizeNote =
  "At this pool size, gauges and forecasts may time out. Run the timing check in Watch's guide on this machine.";
const storageNote =
  "At this size, the pool’s history may stop fitting in Watch. Reduce accounts or quota windows.";
const remedy = "Give Watch more CPU or reduce the number of accounts.";

const timingNote = (seconds: number | "deadline" | "unconfirmed") => {
  if (seconds === "deadline") {
    return `Planning this pool hit Watch’s 25 s limit on this machine. ${remedy}`;
  }
  if (seconds === "unconfirmed") {
    return "Planning was slow on this machine. Watch needs fresh readings to confirm recovery. Check the monitor and its database.";
  }
  return `Planning this pool took ${seconds} s of Watch’s 25 s budget on this machine. Gauges and forecasts may time out. ${remedy}`;
};

// One record for the life of a monitor. Nothing here votes on health.
export const planningPressure = () => {
  let latest = -1;
  let lastCapture = -1;
  let current: Inventory | undefined;
  let samples: Observation[] = [];
  let proven = 0;
  let oversized = false;
  let storage = false;
  let small = 0;
  let trigger: { at: number; seconds: number | "deadline" } | undefined;

  const begin = (now: number) => {
    if (now > latest) {
      latest = now;
      current = undefined;
    }
  };
  const off = (now: number) => {
    if (now !== latest) {
      return;
    }
    current = undefined;
    lastCapture = -1;
    samples = [];
    proven = 0;
    oversized = false;
    storage = false;
    small = 0;
    trigger = undefined;
  };
  const inventory = (now: number, value: Inventory) => {
    if (
      now !== latest ||
      value.capture === null ||
      value.capture <= lastCapture ||
      now < value.capture ||
      now - value.capture >= DEFAULT_MAX_SAMPLE_GAP_MS
    ) {
      return;
    }
    lastCapture = value.capture;
    current = value;
    if (value.storage) {
      storage = true;
      small = 0;
    } else if (value.complete) {
      small = Math.min(history, small + 1);
      if (small === history) {
        storage = false;
      }
    }
    oversized ||= needsTiming(value.windows, proven);
  };

  const recover = () => {
    if (samples.length !== history || !samples.every((s) => s.ready)) {
      return;
    }
    if (samples.every((s) => s.elapsed < clear)) {
      trigger = undefined;
      proven = Math.max(proven, Math.min(...samples.map((s) => s.windows)));
    }
    // A single smaller inventory between two oversized ones cannot
    // retire the sizing note, even if that one plan was fast.
    oversized = samples.some((s) => needsTiming(s.windows, proven));
  };

  const record = (now: number, timing: PlanTiming) => {
    if (now !== latest) {
      return;
    }
    const at = Math.floor(now / minute);
    if (samples.at(-1)?.at === at || (!current && !timing.deadline)) {
      return;
    }
    samples = samples.filter((sample) => at - sample.at < history);
    const sample = observation(at, current, timing);
    current = undefined;
    samples.push(sample);
    if (timing.deadline) {
      trigger = { at, seconds: "deadline" };
    } else if (
      timing.elapsed >= severe ||
      (sample.slow > 0 && samples.filter((s) => s.slow > 0).length >= 2)
    ) {
      trigger = {
        at,
        seconds: Math.round(
          Math.min(planBudgetMs, Math.max(...samples.map((s) => s.slow))) / 1000
        ),
      };
    } else {
      recover();
    }
  };

  const warning = (now: number) => {
    const parts = [];
    if (trigger) {
      // The pre-plan heartbeat still describes the last completed minute.
      // Keep the trigger through the third opportunity to confirm recovery.
      const at = Math.floor(now / minute);
      const through = samples.at(-1)?.at === at ? at : at - 1;
      const recent = through - trigger.at < history;
      parts.push(timingNote(recent ? trigger.seconds : "unconfirmed"));
    } else if (oversized) {
      parts.push(sizeNote);
    }
    if (storage) {
      parts.push(storageNote);
    }
    return parts.length ? parts.join(" ") : undefined;
  };
  return { begin, off, inventory, record, warning };
};
