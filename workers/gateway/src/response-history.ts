// Shared by the personal listeners across reconnects. Only fingerprints
// survive a socket. Keep the active socket's own duplicate check as well.
const RECENT_RESPONSES = 65_536;
export const responseHistory = () => {
  const recent = new Map<string, boolean>();
  const claim = (instance: string, key: string, final: boolean) => {
    const id = `${instance}:${key}`;
    if (recent.get(id) === true || (recent.has(id) && !final)) {
      return false;
    }
    recent.set(id, final);
    if (recent.size > RECENT_RESPONSES) {
      const oldest = recent.keys().next().value;
      if (oldest !== undefined) {
        recent.delete(oldest);
      }
    }
    return true;
  };
  return {
    claim,
    settled: (instance: string, key: string) =>
      recent.get(`${instance}:${key}`),
  };
};
export type ResponseHistory = ReturnType<typeof responseHistory>;
