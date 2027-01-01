// Answers kept for reuse while they are fresh, bounded by the memory they take rather than by
// their number: one warnings feed is 9 MB, one departure board a few kilobytes.

interface KeptAnswer {
  readonly text: string;
  readonly bytes: number;
  readonly until: number;
}

/**
 * Answers kept while fresh, at most `limit` bytes of them; the least recently used go first. A
 * map keeps insertion order, and a hit is moved to the end.
 */
export class AnswerCache {
  readonly #entries = new Map<string, KeptAnswer>();
  #bytes = 0;

  get(key: string, now: number): string | undefined {
    const found = this.#entries.get(key);
    if (found === undefined) {
      return undefined;
    }
    this.#entries.delete(key);
    if (found.until <= now) {
      this.#bytes -= found.bytes;
      return undefined;
    }
    this.#entries.set(key, found);
    return found.text;
  }

  /** Until when a kept answer is fresh; undefined when it isn't kept. */
  until(key: string): number | undefined {
    return this.#entries.get(key)?.until;
  }

  set(key: string, text: string, until: number, limit: number): void {
    const bytes = text.length * 2 + key.length * 2;
    const old = this.#entries.get(key);
    if (old !== undefined) {
      this.#entries.delete(key);
      this.#bytes -= old.bytes;
    }
    if (bytes > limit) {
      return;
    }
    this.#entries.set(key, { bytes, text, until });
    this.#bytes += bytes;
    for (const [oldest, entry] of this.#entries) {
      if (this.#bytes <= limit) {
        break;
      }
      this.#entries.delete(oldest);
      this.#bytes -= entry.bytes;
    }
  }

  get size(): number {
    return this.#bytes;
  }
}
