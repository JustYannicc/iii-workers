// Shared by both personal listeners. A reply with no counts may be
// followed by one measured reading. Preserve uncertainty about warm-ups
// across that gap, even when the two events arrive on different sockets.
export type Reading = "settled" | "unmeasured" | "ambiguous";

const RECENT_RESPONSES = 65_536;

export const responseHistory = () => {
  const recent = new Map<string, Reading>();
  return (instance: string) => {
    const finished = new Map<string, Reading>();
    const lookup = (key: string) =>
      recent.get(`${instance}:${key}`) ?? finished.get(key);
    const claim = (key: string, reading: Reading) => {
      const previous = lookup(key);
      if (previous === "settled" || (previous && reading !== "settled")) {
        return false;
      }
      finished.set(key, reading);
      const id = `${instance}:${key}`;
      recent.set(id, reading);
      if (recent.size > RECENT_RESPONSES) {
        const oldest = recent.keys().next().value;
        if (oldest !== undefined) {
          recent.delete(oldest);
        }
      }
      return true;
    };
    return { claim, lookup };
  };
};

export type ResponseHistory = ReturnType<typeof responseHistory>;
