// The vendor's limit headers, as CLIProxyAPI records them per account (`quota.signals`), turned
// into windows: how much is used, what is left, when it resets. Pure, so the shapes the real
// accounts send are tested as data. Headers it does not interpret stay in `signals`.
import type { Limits } from "./contracts.ts";
import { present } from "./fields.ts";

// Claude: anthropic-ratelimit-unified-<window>-<field>, windows such as 5h, 7d, 7d_oi. A window
// name starts with a digit, which keeps overall fields (overage-status) out.
const CLAUDE =
  /^anthropic-ratelimit-unified-(?<window>\d[0-9a-z_]*)-(?<field>utilization|reset|status|at-limit)$/u;
// Codex: x-codex-<window>-<field>, windows such as primary, secondary, or a named additional limit.
const CODEX =
  /^x-codex-(?<window>.+)-(?<field>used-percent|window-minutes|reset-after-seconds|reset-at|limit-reached)$/u;
const PATTERNS: Readonly<Record<string, RegExp>> = {
  claude: CLAUDE,
  codex: CODEX,
};

type Reading = typeof Limits.Type;
type Window = Reading["windows"][number];
type Mutable<T> = { -readonly [K in keyof T]: T[K] };

const finite = (text: string): number | undefined => {
  const value = Number(text);
  return text.trim() !== "" && Number.isFinite(value) ? value : undefined;
};

const round = (value: number) => Math.round(value * 100) / 100;

/** Milliseconds since the epoch as an ISO instant; undefined when it is none a Date can hold. */
export const isoAt = (ms: number): string | undefined =>
  Number.isFinite(ms) && ms > 0 && ms <= 8.64e15
    ? new Date(ms).toISOString()
    : undefined;

/** Unix seconds as an ISO instant, or undefined when it is not one. */
export const fromUnix = (seconds: number | undefined) =>
  seconds === undefined ? undefined : isoAt(seconds * 1000);

/** An instant the proxy wrote with its own offset, in UTC; undefined when it is no instant. */
export const toUtc = (text: unknown): string | undefined =>
  typeof text === "string" && text !== "" ? isoAt(Date.parse(text)) : undefined;

const setUsed = (window: Mutable<Window>, used: number) => {
  window.usedPercent = round(used);
  window.leftPercent = round(Math.max(0, 100 - used));
};

const readField = (
  window: Mutable<Window>,
  field: string,
  value: string,
  observedAt: number | undefined
) => {
  const number = finite(value);
  switch (field) {
    case "utilization": {
      // A fraction: 0.85 is 85 percent used.
      if (number !== undefined) {
        setUsed(window, number * 100);
      }
      return;
    }
    case "used-percent": {
      if (number !== undefined) {
        setUsed(window, number);
      }
      return;
    }
    case "reset":
    case "reset-at": {
      const at = fromUnix(number);
      if (at !== undefined) {
        window.resetsAt = at;
      }
      return;
    }
    case "reset-after-seconds": {
      // Only when no absolute reset came with it, and only from a known observation time.
      if (
        window.resetsAt === undefined &&
        number !== undefined &&
        observedAt !== undefined
      ) {
        const at = isoAt(observedAt + number * 1000);
        if (at !== undefined) {
          window.resetsAt = at;
        }
      }
      return;
    }
    case "window-minutes": {
      if (number !== undefined && Number.isInteger(number)) {
        window.windowMinutes = number;
      }
      return;
    }
    case "status": {
      window.status = value;
      return;
    }
    default: {
      // at-limit, limit-reached
      if (value === "true" || value === "false") {
        window.limitReached = value === "true";
      }
    }
  }
};

/**
 * The limits of one vendor answer. `signals` maps header names (any case) to values;
 * `observedAt` is when the answer arrived, as the proxy wrote it.
 */
export const readLimits = (
  kind: string,
  signals: Readonly<Record<string, string>>,
  observedAt: unknown
): Reading => {
  const observed = toUtc(observedAt);
  const observedMs = observed === undefined ? undefined : Date.parse(observed);
  const pattern = PATTERNS[kind];
  const windows = new Map<string, Mutable<Window>>();
  const kept: Record<string, string> = {};
  // Relative resets are read last, so an absolute one in the same answer always wins.
  const relative: [Mutable<Window>, string][] = [];
  let status: string | undefined;
  for (const [header, value] of Object.entries(signals)) {
    const name = header.toLowerCase();
    // The scope header identifies something rather than measuring it: kept out of every answer.
    if (name.endsWith("-usage-scope") || typeof value !== "string") {
      continue;
    }
    kept[header] = value;
    if (name === "anthropic-ratelimit-unified-status") {
      status = value;
    }
    const match = pattern?.exec(name);
    if (match === null || match === undefined) {
      continue;
    }
    const { field = "", window: windowName = "" } = match.groups ?? {};
    const window = windows.get(windowName) ?? { name: windowName };
    windows.set(windowName, window);
    if (field === "reset-after-seconds") {
      relative.push([window, value]);
    } else {
      readField(window, field, value, observedMs);
    }
  }
  for (const [window, value] of relative) {
    readField(window, "reset-after-seconds", value, observedMs);
  }
  return {
    ...present({ observedAt: observed, status }),
    signals: kept,
    // A window of 0 minutes is one the plan does not have (Codex sends secondary as 0 then).
    windows: [...windows.values()]
      .filter((window) => window.windowMinutes !== 0)
      .toSorted((a, b) => a.name.localeCompare(b.name)),
  };
};
