// So long a request may wait for its decision before the writer counts as stuck.
const patienceMs = 5000;
// So long it still counts that somebody gave up on the writer.
const rememberedMs = 30_000;

/** Whether the writer still gets through its requests. A decision counts, not a
 * request that gave up: a booking or a settlement that was saved, or a look
 * under the lock that found every account full. */
export const writerProgress = () => {
  let decidedAt = Number.NEGATIVE_INFINITY;
  let waiting = 0;
  // Since when somebody has waited without any decision.
  let since: number | undefined;
  // When the last one left. Only what comes soon after it shares its time.
  let leftAt = 0;
  const forget = () => {
    if (waiting === 0 && performance.now() - leftAt >= rememberedMs) {
      since = undefined;
    }
  };
  return {
    /** A request begins. To be called once it has its account, or ends without.
     * `vain`: not for a reason of its own, but because something did not answer. */
    asked: () => {
      forget();
      waiting += 1;
      const askedAt = performance.now();
      since ??= askedAt;
      let over = false;
      return (vain = false) => {
        if (over) {
          return;
        }
        over = true;
        waiting -= 1;
        leftAt = performance.now();
        // The last one that leaves early takes the time along. One that gave up
        // after so long, or in vain, leaves it for a while: the writer did nothing
        // for it.
        if (
          waiting === 0 &&
          !(vain && decidedAt < askedAt) &&
          since !== undefined &&
          leftAt - since < patienceMs
        ) {
          since = undefined;
        }
      };
    },
    decided: () => {
      decidedAt = performance.now();
      since = waiting > 0 ? decidedAt : undefined;
    },
    /** `idle`: nobody waits, and the last decision was a while ago. */
    now: (): "idle" | "stuck" | "works" => {
      const at = performance.now();
      if (at - decidedAt < patienceMs) {
        return "works";
      }
      forget();
      if (since === undefined) {
        return "idle";
      }
      return at - since < patienceMs ? "works" : "stuck";
    },
  };
};
export type WriterProgress = ReturnType<typeof writerProgress>;

/** Why a check that takes too long cannot be put down to the load alone. A lost
 * lease, a stop or usage it cannot record always counts for more. Undefined if
 * nothing speaks against it. */
export const notOnlyBusy = (
  runtime: { readonly fresh: () => boolean; readonly isStopped: () => boolean },
  ledger: { readonly healthy: boolean },
  progress: Pick<WriterProgress, "now">
) => {
  if (runtime.isStopped()) {
    return "stopped";
  }
  if (!runtime.fresh()) {
    return "lease";
  }
  if (!ledger.healthy) {
    return "usage";
  }
  const now = progress.now();
  return now === "works" ? undefined : now;
};
export type NotOnlyBusy = ReturnType<typeof notOnlyBusy>;
