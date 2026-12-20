// Delay seconds or an HTTP date. Invalid hints require a cooldown too.
const seconds = /^\d+$/u;
const httpDate =
  /^[A-Z][a-z]{2}, \d\d [A-Z][a-z]{2} \d{4} \d\d:\d\d:\d\d GMT$/u;

export const retryDelay = (hint: string | null, now: number): number => {
  if (hint === null || hint === "") {
    return 60;
  }
  if (seconds.test(hint)) {
    return Math.min(
      Number(hint),
      Math.floor((Number.MAX_SAFE_INTEGER - now) / 1000)
    );
  }
  const date = httpDate.test(hint) ? Date.parse(hint) : Number.NaN;
  return Number.isFinite(date)
    ? Math.max(0, Math.ceil((date - now) / 1000))
    : 60;
};
