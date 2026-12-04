// What makes a line look private: something that points at one machine, network or person.
// Used by check-public.ts; tested by check-public.test.ts.

// The last label of a host a public document may name.
const PUBLIC_TLDS = new Set([
  "ai",
  "app",
  "com",
  "dev",
  "io",
  "md",
  "net",
  "org",
  "run",
  "sh",
  "ts",
  "website",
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
    labels.length >= 2 && PUBLIC_TLDS.has(last) && !name.endsWith(".ts.net")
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
    test: matches(
      /\b(?:10\.\d+|192\.168|172\.(?:1[6-9]|2\d|3[01])|169\.254)\.\d+\.\d+\b/u
    ),
    why: "private network address",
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
      /\/Users\/[A-Za-z]|\/home\/[A-Za-z]|\/root\/|\/(?:private\/)?var\/folders\/|[A-Za-z]:\\Users\\|~\/[A-Za-z]|~\/\.ssh\//u
    ),
    why: "home or machine directory",
  },
  { test: matches(/BEGIN [A-Z ]*PRIVATE KEY/u), why: "private key" },
  {
    test: matches(
      /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|\bgithub_pat_\w{20,}|\bsk-ant-[\w-]{10,}|\bsk-[A-Za-z0-9]{32,}|\bxox[abprs]-[\w-]{10,}|\bAKIA[0-9A-Z]{16}\b|\bAIza[\w-]{30,}/u
    ),
    why: "credential",
  },
  {
    test: (line) =>
      [
        ...line.matchAll(
          /\b[\w.+-]+@(?<domain>[\w-]+(?:\.[\w-]+)*\.[a-z]{2,})\b/giu
        ),
      ].some(
        (match) =>
          !/^(?:example\.(?:com|org|net)|users\.noreply\.github\.com)$/iu.test(
            match.groups?.domain ?? ""
          )
      ),
    why: "email address",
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

/**
 * `check-public: allow <reason>` allows the line it is on and the line after it (in code, put it
 * in a comment above); the reason is required.
 */
export const INLINE_ALLOW = /check-public: allow \S.{3,}/u;
