// A writer that saved no request for so long is not busy but stuck.
const savedMs = 5000;

/** Whether a check that takes too long has no other cause than the load. Only a
 * request that was saved a moment ago proves that a slow writer still works, and
 * a lost lease, a stop or usage it cannot record always counts for more. */
export const onlyBusy = (
  runtime: { readonly fresh: () => boolean; readonly isStopped: () => boolean },
  ledger: { readonly healthy: boolean },
  savedAt: number
) =>
  !runtime.isStopped() &&
  runtime.fresh() &&
  ledger.healthy &&
  performance.now() - savedAt < savedMs;
