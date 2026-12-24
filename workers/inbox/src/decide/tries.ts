// How often showing oneself may fail before the page stops looking for a while. Every request comes from
// the server in front, so this counts them all together: nothing that names a caller can be believed.
const WINDOW_MS = 60_000;
export const MOST_FAILED = 10;

interface Try {
  readonly at: number;
}

export class Tries {
  private open: readonly Try[] = [];

  /**
   * Counts a try before it is looked at, so many at once are no way around the limit. Undefined when too
   * many failed within the last minute: a right one then waits too.
   */
  begin(now: number): Try | undefined {
    this.open = this.open.filter(({ at }) => at > now - WINDOW_MS);
    if (this.open.length >= MOST_FAILED) {
      return;
    }
    const begun = { at: now };
    this.open = [...this.open, begun];
    return begun;
  }

  /** Takes one back that turned out right. */
  succeeded(begun: Try) {
    this.open = this.open.filter((each) => each !== begun);
  }
}
