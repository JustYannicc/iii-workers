// Both clocks are read at once. Anything beyond this is a clock that was set.
export const toleranceMs = 1000;

/**
 * Wall time, and word of every step in it. Only the monotonic clock can tell a
 * step from time that passed. A suspended host stops that clock, so waking up
 * is a step forwards.
 */
export const writerClock = (stepped: (byMs: number) => void) => {
  let offset = Date.now() - performance.now();
  return () => {
    const at = Date.now();
    const step = at - performance.now() - offset;
    if (Math.abs(step) > toleranceMs) {
      offset += step;
      stepped(Math.round(step));
    }
    return at;
  };
};
