// How often showing oneself may fail before the page stops looking for a while. Every request comes from
// the server in front, so this counts them all together: nothing that names a caller can be believed.
const WINDOW_MS = 60_000;
export const MOST_FAILED = 10;

export class Tries {
  private failed: readonly number[] = [];

  /** Whether too many failed within the last minute. A right one then waits too. */
  isFull(now: number) {
    this.failed = this.failed.filter((at) => at > now - WINDOW_MS);
    return this.failed.length >= MOST_FAILED;
  }

  fail(now: number) {
    this.failed = [...this.failed.slice(1 - MOST_FAILED), now];
  }
}
