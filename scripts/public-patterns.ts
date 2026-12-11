// What makes a line look private: something that points at one machine, network or person.
// Used by check-public.ts; tested by check-public.test.ts.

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

interface Rule {
  readonly why: string;
  readonly test: (line: string) => boolean;
}

const matches =
  (pattern: RegExp) =>
  (line: string): boolean =>
    pattern.test(line);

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
      ].some((match) => !isVersion(line, match)),
    why: "private network address",
  },
  {
    // An address with a port and no scheme: somebody's machine unless it is this one.
    test: (line) =>
      [
        ...line.matchAll(
          /(?<![\w.])(?<ip>\d{1,3}(?:\.\d{1,3}){3}):\d{2,5}\b/gu
        ),
      ].some((match) => {
        const ip = match.groups?.ip ?? "";
        return (
          !LOCAL_HOSTS.has(ip) &&
          !ip.startsWith("127.") &&
          !isVersion(line, match)
        );
      }),
    why: "address of a machine",
  },
  {
    // A host and port without a scheme: a machine's name, a colon, its port.
    test: (line) =>
      [
        ...line.matchAll(
          /(?<![\w./:@<>${}-])(?<host>[a-z][\w-]*(?:\.[\w-]+)*):\d{4,5}\b/giu
        ),
      ].some((match) => {
        const host = (match.groups?.host ?? "").toLowerCase();
        return !NOT_HOSTS.has(host) && !publicHost(host);
      }),
    why: "a machine and port",
  },
  {
    test: matches(/(?<![\w:])f[cd][0-9a-f]{2}:[0-9a-f]{0,4}:[0-9a-f:]*/iu),
    why: "private IPv6 address",
  },
  {
    test: matches(
      /\b[a-z0-9-]+\.(?:local|lan|internal|home\.arpa|localdomain)\b(?![\w-])/iu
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
      ].some((match) => !publicHost(match.groups?.host ?? "")),
    why: "URL of a private host",
  },
  {
    // ssh, scp, rsync, mosh: a machine reached by its name.
    test: (line) =>
      [
        ...line.matchAll(
          /\b(?:ssh|scp|rsync|mosh)\s+(?:-\S+\s+(?:\S+\s+)?)*(?:[\w.-]+@)?(?<host>[a-z][\w.-]*)/giu
        ),
      ].some(
        (match) =>
          !PROSE.has((match.groups?.host ?? "").toLowerCase()) &&
          !publicHost(match.groups?.host ?? "")
      ),
    why: "a machine reached by name",
  },
  {
    test: matches(
      /\/Users\/[A-Za-z]|\/home\/[A-Za-z]|\/root\/|\/(?:private\/)?var\/folders\/|[A-Za-z]:\\Users\\|~\/[A-Z]|~\/\.(?:ssh|aws|gnupg|kube|docker|netrc)\b/u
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
      ].some((match) => {
        const domain = match.groups?.domain ?? "";
        // `git@github.com:owner/repo`: a git remote on a public host, not a person.
        if (line[match.index + match[0].length] === ":" && publicHost(domain)) {
          return false;
        }
        return !/^(?:example\.(?:com|org|net)|users\.noreply\.github\.com)$/iu.test(
          domain
        );
      }),
    why: "email address",
  },
  {
    // Who looks after an upstream filing, and when the next one goes out, are private notes.
    test: matches(/;\s*thread: |\blooked after by\b|\bledger dispatcher\b/iu),
    why: "who looks after a filing (private)",
  },
];

/** A literal or `/regex/flags` from the maintainer's local deny file, as a rule. */
export const denyRule = (entry: string): Rule => {
  const regex = /^\/(?<source>.+)\/(?<flags>[a-z]*)$/u.exec(entry);
  const pattern =
    regex?.groups === undefined
      ? new RegExp(entry.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "iu")
      : new RegExp(regex.groups.source ?? "", regex.groups.flags ?? "");
  return { test: matches(pattern), why: "on the local deny list" };
};

const decoded = (line: string): string => {
  try {
    return decodeURIComponent(line);
  } catch {
    return line;
  }
};

/** Why `line` looks private, or nothing. A URL-encoded line is read decoded too. */
export const problems = (
  line: string,
  extra: readonly Rule[] = []
): string[] => {
  const forms = [...new Set([line, decoded(line)])];
  return [...RULES, ...extra]
    .filter((rule) => forms.some((form) => rule.test(form)))
    .map((rule) => rule.why);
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
