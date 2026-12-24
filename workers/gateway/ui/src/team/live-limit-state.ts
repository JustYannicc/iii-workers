import * as Atom from "effect/reactivity/Atom";
import { currentLimits } from "health-contract/live-limits";

import {
  teamLiveLimits,
  TeamNotConfigured,
} from "../../../src/team/panels-contract.ts";
import { freshRead } from "./fresh-read.ts";

const source = freshRead(
  teamLiveLimits,
  {},
  (failure) => failure instanceof TeamNotConfigured,
  "manual"
);

// A page with only snapshots needs no reads between quarter boundaries.
// Expiring a row on screen must never delay the next scheduled read.
const polling = Atom.make((get) => {
  const panel = get(source.panel);
  if (panel.kind === "shown" || panel.kind === "failed") {
    const now = Date.now();
    let due = now + 60_000;
    if (panel.kind === "shown" && currentLimits(panel.value, now)) {
      const { rows, expiresAt } = panel.value;
      due =
        rows.length && rows.every((row) => row.cadence === "quarter")
          ? expiresAt
          : Math.min(due, expiresAt);
    }
    const refresh = () => {
      if (!document.hidden && Date.now() >= due) {
        get.set(source.retry, undefined);
      }
    };
    const timer = setTimeout(refresh, due - now);
    document.addEventListener("visibilitychange", refresh);
    get.addFinalizer(() => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
    });
  }
  return panel;
});

export const teamLimitSnapshot = Atom.make((get) => {
  const panel = get(polling);
  const now = Date.now();
  if (panel.kind !== "shown") {
    return { now, state: panel.kind };
  }
  const report = currentLimits(panel.value, now);
  if (!report) {
    return { now, state: "failed" };
  }
  const end = Math.min(
    report.expiresAt,
    ...report.rows.flatMap((row) =>
      row.cadence === "live"
        ? [row.nextReset ?? row.validUntil, row.validUntil]
        : []
    )
  );
  const check = () => {
    get.refreshSelf();
  };
  const timer = setTimeout(check, end - now);
  window.addEventListener("focus", check);
  document.addEventListener("visibilitychange", check);
  get.addFinalizer(() => {
    clearTimeout(timer);
    window.removeEventListener("focus", check);
    document.removeEventListener("visibilitychange", check);
  });
  return { now, state: "shown", report };
});
