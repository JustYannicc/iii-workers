// How many holds each caller has, as far as this writer knows without asking the
// database. No other writer has any in this generation. A hold is added once it
// is saved and dropped before its settlement is written, so the count can be too
// low for a moment, never too high: it may refuse, and never lets anything in.
export const ownHolds = () => {
  const callers = new Map<string, string>();
  const counts = new Map<string, number>();
  return {
    add: (id: string, caller: string) => {
      if (!callers.has(id)) {
        callers.set(id, caller);
        counts.set(caller, (counts.get(caller) ?? 0) + 1);
      }
    },
    drop: (id: string) => {
      const caller = callers.get(id);
      if (caller === undefined) {
        return;
      }
      callers.delete(id);
      const left = (counts.get(caller) ?? 0) - 1;
      if (left > 0) {
        counts.set(caller, left);
      } else {
        counts.delete(caller);
      }
    },
    count: (caller: string) => counts.get(caller) ?? 0,
  };
};
