// The socket wrapper reports a stop racing exit 81 or 82 separately.
export const writerFaultExit = 81;
const freshnessExpired = 82;
const shutdownTimedOut = 83;

// An interrupted PostgreSQL COMMIT can still be waiting when the scope closes.
// This timer belongs to the process and never tries to release the lease.
export const writerWatchdog = (
  drainMs: number,
  exit: (code: number) => void,
  declare?: (deadlineAt: number) => void
) => {
  let freshUntil = Infinity;
  let stopAt = Infinity;
  let stopCode = shutdownTimedOut;
  let timer: NodeJS.Timeout | undefined;

  const arm = () => {
    clearTimeout(timer);
    const remaining = Math.min(freshUntil, stopAt) - performance.now();
    if (remaining <= 0) {
      exit(freshUntil < stopAt ? freshnessExpired : stopCode);
      return;
    }
    timer = setTimeout(arm, Math.ceil(remaining));
  };
  const stop = (ms: number, code: number) => {
    const end = performance.now() + ms;
    if (end < stopAt) {
      stopAt = end;
      stopCode = code;
      arm();
    }
  };

  return {
    shutdown: () => {
      stop(drainMs + 4000, shutdownTimedOut);
    },
    fault: () => {
      stop(5000, writerFaultExit);
    },
    confirmed: (remainingMs: number) => {
      const now = performance.now();
      // A late reply cannot rescue a process whose timer is already due.
      if (now >= freshUntil) {
        arm();
        return;
      }
      freshUntil = now + remainingMs;
      arm();
      // Project only the accepted monotonic deadline, with the wall clock of
      // this moment: it may have been set since the start. The timer never
      // publishes.
      declare?.(Math.ceil(Date.now() + remainingMs));
    },
  };
};
