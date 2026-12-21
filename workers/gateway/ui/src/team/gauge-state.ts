import * as Atom from "effect/reactivity/Atom";

import type { teamGauges } from "../../../src/team/panels-contract.ts";
import { gauges } from "./panels-state.ts";

const lifetime = 120_000;

export const expires = (
  row: (typeof teamGauges.output.Type)["providers"][number]
) => {
  if ("expiresAt" in row) {
    return Math.min(row.expiresAt, row.observedAt + lifetime);
  }
  if (row.state === "unavailable" && row.accounts && row.observedAt !== null) {
    return row.observedAt + lifetime;
  }
  return null;
};

// Age the displayed answer without running another projection.
export const gaugeSnapshot = Atom.make((get) => {
  const panel = get(gauges.panel);
  const now = Date.now();
  if (panel.kind === "shown") {
    const next = Math.min(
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
