// What makes a line look private: something that points at one machine, network or person.
// Used by check-public.ts; tested by check-public.test.ts. The rules about how the work was
// organised are in public-process.ts.

import { PROCESS_RULES } from "./public-process.ts";
import { matches } from "./public-rule.ts";
import type { Exception, Rule } from "./public-rule.ts";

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
    test: matches(
      /\b[a-z0-9-]+\.(?:local|lan|internal|home\.arpa|localdomain)\b(?![\w-]|\.\w)/iu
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
    test: (line) =>
      [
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
      })?.[0],
    why: "email address",
  },
  ...PROCESS_RULES,
];

/**
 * The attribution lines a commit or pull request ends with, allowed as they are: the
 * Co-Authored-By trailer with a no-reply address, and the "Generated with" line.
 */
export const attribution = (line: string): boolean =>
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

// What stands in for a word a file may hold once a rule has found it, so the rule reads on past it:
// no rule finds anything in it, nor across it.
const HIDDEN = "\u0000";

/**
 * What `rule` finds in `form` that is not a word `allowed` lets pass. A word passes only as the
 * whole finding: it is hidden where it stands and the rule reads the line again, so a later finding
 * of the same rule on that line is still caught.
 */
const findingOf = (
  rule: Rule,
  form: string,
  allowed: (exception: Exception) => boolean
): string | undefined => {
  let rest = form;
  for (let left = form.length + 1; left > 0; left -= 1) {
    const word = rule.test(rest);
    if (word === undefined || !allowed({ why: rule.why, word })) {
      return word;
    }
    rest = rest.replace(word, HIDDEN.repeat(word.length));
  }
  return undefined;
};

/**
 * Why `line` looks private, each reason with the words that matched, or nothing. A URL-encoded
 * line is read decoded too. `text` is a line of a commit message or a pull request's title or
 * description, where a few more rules apply. `allowed` lets a rule's whole finding pass (a file's
 * listed exceptions); nothing passes by default.
 */
export const problems = (
  line: string,
  extra: readonly Rule[] = [],
  {
    text = false,
    allowed = () => false,
  }: {
    readonly text?: boolean;
    readonly allowed?: (exception: Exception) => boolean;
  } = {}
): string[] => {
  const forms = [...new Set([line, decoded(line)])];
  return [...RULES, ...extra]
    .filter((rule) => text || rule.textOnly !== true)
    .flatMap((rule) => {
      const found = forms
        .map((form) => findingOf(rule, form, allowed))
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
  /**
   * Words of third-party code held to its source that a rule finds and that may stay
   * (public-files.ts, `exceptions`): each passes only as that rule's whole finding.
   */
  readonly exceptions?: readonly Exception[];
}

/**
 * The lines of `source` that look private, as `name:line: (reasons) text`. A marker allows a line
 * of a file only; a title, a description or a commit message is reworded instead. The
 * attribution lines and the lines `isAllowed` names pass. A deny rule's exemptions leave a file
 * (named from the checkout root) alone, never a text. A file's `exceptions` pass only as a rule's
 * whole finding, and the rule reads on past them; `used` hears each one that did.
 */
export const flaggedLines = (
  { name, lines, exceptions = [], text }: Source,
  extra: readonly Rule[] = [],
  isAllowed: (name: string, line: string) => boolean = () => false,
  used: (exception: Exception) => void = () => {
    // Nobody is listening.
  }
): string[] => {
  const rules = text
    ? extra
    : extra.filter((rule) => rule.exempts?.(name) !== true);
  const allowed = (found: Exception) => {
    const listed = exceptions.find(
      ({ why, word }) => why === found.why && word === found.word
    );
    if (listed !== undefined) {
      used(listed);
    }
    return listed !== undefined;
  };
  return lines.flatMap((line, index) => {
    if (
      (!text && allowedByMarker(lines, index)) ||
      attribution(line) ||
      isAllowed(name, line.trim())
    ) {
      return [];
    }
    const why = problems(line, rules, {
      allowed: text ? () => false : allowed,
      text,
    });
    return why.length === 0
      ? []
      : [`${name}:${index + 1}: (${why.join(", ")}) ${line.trim()}`];
  });
};
