// One rule of check:public: what it is about, and the words of a line that break it.
// Shared by public-patterns.ts and public-process.ts.

export interface Rule {
  readonly why: string;
  /** The words of `line` that break the rule, or nothing. */
  readonly test: (line: string) => string | undefined;
  /** Only in text (a commit message, a pull request's description), not in files. */
  readonly textOnly?: boolean;
  /** Whether the rule leaves this file (a path from the checkout root, with /) alone. Files only. */
  readonly exempts?: (file: string) => boolean;
}

/**
 * A word a rule finds in one file that the file may hold: the rule's `why` and the whole word it
 * found, compared for equality once the rule has found it.
 */
export interface Exception {
  readonly why: string;
  readonly word: string;
}

export const matches =
  (pattern: RegExp) =>
  (line: string): string | undefined =>
    pattern.exec(line)?.[0];
