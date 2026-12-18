// What makes a line look private: something that points at one machine, network or person.
// Used by check-public.ts; tested by check-public.test.ts. The rules about how the work was
// organised are in public-process.ts.

import { PROCESS_RULES } from "./public-process.ts";
import { matches } from "./public-rule.ts";
import type { Rule } from "./public-rule.ts";

// The last label of a host a public document may name, besides any two-letter country code
// (`.de`, `.rs`, `.co.uk`).
const PUBLIC_TLDS = new Set([
  "app",
  "biz",
  "cloud",
  "codes",
  "com",
  "dev",
  "edu",
  "email",
  "gov",
  "info",
  "link",
  "live",
  "mil",
  "net",
  "online",
  "org",
  "page",
  "run",
  "site",
  "studio",
  "tech",
  "tools",
  "website",
  "xyz",
]);
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "0.0.0.0", "::1"]);

/** Whether `host` may appear in a public file: a public domain, or this machine. */
const publicHost = (host: string): boolean => {
  const name = host.toLowerCase().replaceAll(/^\[|\]$/gu, "");
  // A placeholder (`<host>`, `${host}`) names nobody's machine.
  if (/[$<{]/u.test(name) || LOCAL_HOSTS.has(name) || name.startsWith("127.")) {
    return true;
  }
  if (/^[\d.]+$/u.test(name)) {
    // A public IP address is still somebody's machine.
    return false;
  }
  const labels = name.split(".");
  const last = labels.at(-1) ?? "";
  return (
    labels.length >= 2 &&
    (PUBLIC_TLDS.has(last) || /^[a-z]{2}$/u.test(last)) &&
    !name.endsWith(".ts.net")
  );
};

// Single words that come before `:<number>` in code and prose, not host names.
const NOT_HOSTS = new Set([
  "col",
  "column",
  "line",
  "max",
  "min",
  "ms",
  "pid",
  "port",
  "size",
  "step",
  "timeout",
]);

/** Whether `match` reads as a version number: after `v`, `@` or "version", or with a fifth part. */
const isVersion = (line: string, match: RegExpExecArray | RegExpMatchArray) => {
  const at = match.index ?? 0;
  return (
    /(?:\bv|@|version["']?\s*[:=]?\s*["']?)$/iu.test(line.slice(0, at)) ||
    /^\.\d/u.test(line.slice(at + match[0].length))
  );
};

// Words that follow "ssh" in a sentence, not a host name.
const PROSE = new Set([
  "a",
  "an",
  "and",
  "as",
  "for",
  "in",
  "into",
  "is",
  "keys",
  "or",
  "the",
  "to",
  "with",
]);

// What may stand before a match and still be part of the same address or host name.
const HOST_LABEL = /[a-z0-9.-]/iu;
const MAILBOX_CHAR = /[\w.!#$%&'*+/=?^`{|}~-]/u;

/**
 * The words of `match`, widened to the left over the characters `part` takes, so a report names
 * the whole address or host and not the end of it that the pattern happened to start on.
 */
const whole = (
  line: string,
  match: RegExpExecArray | RegExpMatchArray | null,
  part: RegExp
): string | undefined => {
  if (match === null) {
    return undefined;
  }
  let start = match.index ?? 0;
  while (start > 0 && part.test(line[start - 1] ?? "")) {
    start -= 1;
  }
  // The dots of a spread or a property path before the name are not part of it.
  return line
    .slice(start, (match.index ?? 0) + match[0].length)
    .replace(/^[.-]+/u, "");
};

const RULES: readonly Rule[] = [
  { test: matches(/[a-z0-9-]+\.ts\.net/iu), why: "tailnet name" },
  {
    test: matches(/\b100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+\b/u),
    why: "tailnet address",
  },
  {
    test: (line) =>
      [
        ...line.matchAll(
          /\b(?:10\.\d+|192\.168|172\.(?:1[6-9]|2\d|3[01])|169\.254)\.\d+\.\d+\b/gu
        ),
      ].find((match) => !isVersion(line, match))?.[0],
    why: "private network address",
  },
  {
    // An address with a port and no scheme: somebody's machine unless it is this one.
    test: (line) =>
      [
        ...line.matchAll(
          /(?<![\w.])(?<ip>\d{1,3}(?:\.\d{1,3}){3}):\d{2,5}\b/gu
        ),
      ].find((match) => {
        const ip = match.groups?.ip ?? "";
        return (
          !LOCAL_HOSTS.has(ip) &&
          !ip.startsWith("127.") &&
          !isVersion(line, match)
        );
      })?.[0],
    why: "address of a machine",
  },
  {
    // A host and port without a scheme: a machine's name, a colon, its port.
    test: (line) =>
      [
        ...line.matchAll(
          /(?<![\w./:@<>${}-])(?<host>[a-z][\w-]*(?:\.[\w-]+)*):\d{4,5}\b/giu
        ),
      ].find((match) => {
        const host = (match.groups?.host ?? "").toLowerCase();
        return !NOT_HOSTS.has(host) && !publicHost(host);
      })?.[0],
    why: "a machine and port",
  },
  {
    test: matches(/(?<![\w:])f[cd][0-9a-f]{2}:[0-9a-f]{0,4}:[0-9a-f:]*/iu),
    why: "private IPv6 address",
  },
  {
    // Named whole, every label of it, not only the last two.
    test: (line) =>
      whole(
        line,
        /\b[a-z0-9-]+\.(?:local|lan|internal|home\.arpa|localdomain)\b(?![\w-]|\.\w)/iu.exec(
          line
        ),
        HOST_LABEL
      ),
    why: "local network name",
  },
  {
    // Any URL whose host is not a public domain or this machine.
    test: (line) =>
      [
        ...line.matchAll(
          /\b(?:wss?|https?|ssh|ftp|tcp|grpc|redis|postgres(?:ql)?):\/\/(?:[^\s/@]+@)?(?<host>\[[^\]]+\]|[^\s/:?#"'`)>]+)/giu
        ),
      ].find((match) => !publicHost(match.groups?.host ?? ""))?.[0],
    why: "URL of a private host",
  },
  {
    // ssh, scp, rsync, mosh: a machine reached by its name.
    test: (line) =>
      [
        ...line.matchAll(
          /\b(?:ssh|scp|rsync|mosh)\s+(?:-\S+\s+(?:\S+\s+)?)*(?:[\w.-]+@)?(?<host>[a-z][\w.-]*)/giu
        ),
      ].find(
        (match) =>
          !PROSE.has((match.groups?.host ?? "").toLowerCase()) &&
          !publicHost(match.groups?.host ?? "")
      )?.[0],
    why: "a machine reached by name",
  },
  {
    test: matches(
      /(?<![\w.-])\/Users\/[A-Za-z]|(?<![\w.-])\/home\/[A-Za-z]|(?<![\w.-])\/root\/|\/(?:private\/)?var\/folders\/|[A-Za-z]:\\Users\\|~\/[A-Z]|~\/\.(?:ssh|aws|gnupg|kube|docker|netrc)\b/u
    ),
    why: "home or machine directory",
  },
  { test: matches(/BEGIN [A-Z ]*PRIVATE KEY/u), why: "private key" },
  {
    test: matches(
      /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|\bgithub_pat_\w{20,}|\bsk-ant-[\w-]{10,}|\bsk-(?:proj|svcacct|admin)-[\w-]{20,}|\bsk-[A-Za-z0-9]{32,}|\bxox[abprs]-[\w-]{10,}|\bAKIA[0-9A-Z]{16}\b|\bAIza[\w-]{30,}|\beyJ[\w-]{8,}\.eyJ[\w-]{8,}\.[\w-]{8,}|\bBearer\s+(?![<$])[\w.~+/-]{20,}/u
    ),
    why: "credential",
  },
  {
    test: matches(
      /\b(?:password|passwd|pwd)=(?!["']?(?:\$|<|\{|\*{3}|%s))[^\s"'&]{3,}/iu
    ),
    why: "password",
  },
  {
    test: (line) => {
      const found = [
        ...line.matchAll(
          /\b[\w.+-]+@(?<domain>[\w-]+(?:\.[\w-]+)*\.[a-z]{2,})\b/giu
        ),
      ].find((match) => {
        const domain = match.groups?.domain ?? "";
        // `git@github.com:owner/repo`: a git remote on a public host, not a person.
        if (line[match.index + match[0].length] === ":" && publicHost(domain)) {
          return false;
        }
        return !/^(?:example\.(?:com|org|net)|users\.noreply\.github\.com)$/iu.test(
          domain
        );
      });
      // Named whole: the address's every character before the `@` (`d'amara@…`).
      return found === undefined ? undefined : whole(line, found, MAILBOX_CHAR);
    },
    why: "email address",
  },
  ...PROCESS_RULES,
];

/** The reasons of the built-in rules: what a digest pin may name for a file to be read without. */
export const BUILT_IN_REASONS: readonly string[] = [
  ...new Set(RULES.map((rule) => rule.why)),
];

/**
 * The attribution lines a commit or pull request ends with, allowed as they are: the
 * Co-Authored-By trailer with a no-reply address, and the "Generated with" line; and GitHub's own
 * identity, the committer of what is merged or edited on its website.
 */
export const attribution = (line: string): boolean =>
  // check-public: allow-next-line GitHub's own committer address
  line.trim() === "GitHub <noreply@github.com>" ||
  // check-public: allow-next-line the attribution trailer's own address
  /^Co-Authored-By: [^<>]+ <(?:noreply@anthropic\.com|[\w.+-]+@users\.noreply\.github\.com)>$/iu.test(
    line.trim()
  ) ||
  /^🤖 Generated with \[Claude Code\]\(https:\/\/claude\.com\/claude-code\)$/u.test(
    line.trim()
  );

const decoded = (line: string): string => {
  try {
    return decodeURIComponent(line);
  } catch {
    return line;
  }
};

/**
 * Why `line` looks private, each reason with the words that matched, or nothing. A URL-encoded
 * line is read decoded too. `text` is a line of a commit message or a pull request's title or
 * description, where a few more rules apply. `skipping` names built-in rules, by their reason, to
 * leave out; the `extra` rules (the private list) always apply.
 */
export const problems = (
  line: string,
  extra: readonly Rule[] = [],
  {
    skipping = [],
    text = false,
  }: { readonly skipping?: readonly string[]; readonly text?: boolean } = {}
): string[] => {
  const forms = [...new Set([line, decoded(line)])];
  return [...RULES.filter((rule) => !skipping.includes(rule.why)), ...extra]
    .filter((rule) => text || rule.textOnly !== true)
    .flatMap((rule) => {
      const found = forms
        .map((form) => rule.test(form))
        .find((words) => words !== undefined);
      return found === undefined ? [] : [`${rule.why}: "${found}"`];
    });
};

/** `check-public: allow <reason>` allows the line it is on, and only that one. */
export const INLINE_ALLOW = /check-public: allow \S.{3,}/u;
/**
 * `check-public: allow-next-line <reason>` allows the line after it, and only that one (in code,
 * a comment above the line). The reason is required for both.
 */
export const NEXT_LINE_ALLOW = /check-public: allow-next-line \S.{3,}/u;

/** Whether line `index` of `lines` is allowed by a marker: its own, or one on the line before. */
export const allowedByMarker = (lines: readonly string[], index: number) =>
  INLINE_ALLOW.test(lines[index] ?? "") ||
  NEXT_LINE_ALLOW.test(lines[index - 1] ?? "");

/** Something to check: a name for the report, its lines, and whether it is text or a file. */
export interface Source {
  readonly name: string;
  readonly lines: readonly string[];
  /** A commit message or a pull request's title and description, not a file. */
  readonly text: boolean;
  /** Read with the built-in rules alone, never the private list: a commit's author and committer. */
  readonly builtInOnly?: boolean;
  /** Built-in rules, by their reason, this file is read without (a digest pin's). Files only. */
  readonly skipping?: readonly string[];
  /**
   * The file's path, which a private rule's exemptions and `isAllowed` are matched against: `name`
   * when not given, and none at all for `null` (a path that is not UTF-8). Files only.
   */
  readonly exemptName?: string | null;
}

/**
 * The lines of `source` that look private, as `name:line: (reasons) text`. A marker allows a line
 * of a file only; a title, a description or a commit message is reworded instead. The
 * attribution lines and the lines `isAllowed` names (by the file's path) pass. A deny rule's exemptions leave a file
 * (named from the checkout root) alone, never a text.
 */
export const flaggedLines = (
  { builtInOnly, exemptName, name, lines, skipping = [], text }: Source,
  extra: readonly Rule[] = [],
  isAllowed: (name: string, line: string) => boolean = () => false,
  onlyReasons?: readonly string[]
): string[] => {
  const ownRules = builtInOnly === true ? [] : extra;
  const rules = text
    ? ownRules
    : ownRules.filter(
        (rule) =>
          exemptName === null || rule.exempts?.(exemptName ?? name) !== true
      );
  return lines.flatMap((line, index) => {
    if (
      (!text && allowedByMarker(lines, index)) ||
      attribution(line) ||
      isAllowed(exemptName ?? name, line.trim())
    ) {
      return [];
    }
    const why =
      onlyReasons === undefined
        ? problems(line, rules, {
            skipping: text ? [] : skipping,
            text,
          })
        : problems(line).filter((found) =>
            onlyReasons.includes(found.slice(0, found.lastIndexOf(': "')))
          );
    return why.length === 0
      ? []
      : [`${name}:${index + 1}: (${why.join(", ")}) ${line.trim()}`];
  });
};
