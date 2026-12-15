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

export const matches =
  (pattern: RegExp) =>
  (line: string): string | undefined =>
    pattern.exec(line)?.[0];
