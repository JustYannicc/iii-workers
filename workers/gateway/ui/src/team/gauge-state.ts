import * as Atom from "effect/reactivity/Atom";
import { severalRequests } from "health-contract/forecast-view";

import { pollVisible } from "../pool/visible.ts";
import type { Panel } from "./fresh-read.ts";
import { gauges } from "./panels-state.ts";
import type { PageGauge, PageGauges } from "./panels-state.ts";

const lifetime = 120_000;
// An answer can be 71 seconds old in its capture, and the next capture is due 86
// seconds after that one. Watch says which of it applies.
const longestEstimate = 160_000;

export const expires = (row: PageGauge) => {
  if ("expiresAt" in row) {
    return Math.min(row.expiresAt, row.observedAt + longestEstimate);
  }
  if (
    row.state === "unavailable" &&
    (row.accounts !== undefined || row.reason !== undefined) &&
    // It is about closed weeks, not about the last reading.
    row.reason !== severalRequests &&
    row.observedAt !== null
  ) {
    return row.observedAt + lifetime;
  }
  return null;
};

interface PollState {
  readonly panel: Panel<PageGauges>;
  readonly retry: boolean;
}

// Only a reusable projection earns a retry on the next visible minute.
// Remember that permission through the pending read, never its figures.
const current = Atom.make((get): PollState => {
  const panel = get(gauges.panel);
  const previous = get.self<PollState>();
  const retry = previous._tag === "Some" && previous.value.retry;
  const live = panel.kind === "shown" && panel.value.projectedAt !== undefined;
  if (live || (panel.kind === "failed" && retry)) {
    get.addFinalizer(
      pollVisible(document, () => {
        get.set(gauges.retry, undefined);
      })
    );
  }
  return { panel, retry: live || (panel.kind === "reading" && retry) };
});

// Expiry and age updates must not postpone the next observation.
export const gaugeSnapshot = Atom.make((get) => {
  const { panel } = get(current);
  const now = Date.now();
  if (panel.kind === "shown") {
    const next = Math.min(
      panel.value.projectedAt === undefined ? Infinity : now + 30_000,
      ...panel.value.providers.flatMap((row) => {
        const end = expires(row);
        return end !== null && end > now ? [end] : [];
      })
    );
    const check = () => {
      get.refreshSelf();
    };
    const timer = Number.isFinite(next)
      ? setTimeout(check, Math.max(0, next - Date.now()))
      : undefined;
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    get.addFinalizer(() => {
      clearTimeout(timer);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    });
  }
  return { panel, now };
});
