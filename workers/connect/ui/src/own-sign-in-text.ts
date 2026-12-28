// What a person hands over of the sign-in in their own browser: a command from "Copy as cURL", or a
// cookie file. The text is only read, in this page: never run, opened or repeated in an answer. What
// is not a cookie for one of the service's own addresses is dropped here and never leaves the page.
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { Mutable } from "./suites.ts";

/** One cookie, as connect takes it. */
export interface OwnCookie {
  readonly domain: string;
  readonly expires?: number;
  readonly host_only: boolean;
  readonly http_only?: boolean;
  readonly name: string;
  readonly path?: string;
  readonly same_site?: string;
  readonly secure?: boolean;
  readonly value: string;
}

export type OwnSignIn =
  /** The service's cookies, and how many others there were. */
  | {
      readonly kind: "read";
      readonly cookies: readonly OwnCookie[];
      readonly others: number;
    }
  /** A command for an address that is not the service's: nothing of it is kept. */
  | { readonly kind: "elsewhere" }
  | { readonly kind: "nothing" };

/** Longer than any cookie file a browser writes; read no further. */
const LONGEST = 8_000_000;

const bare = (domain: string) =>
  domain.trim().toLowerCase().replace(/^\.+/u, "");

/** Whether a cookie goes to one of the hosts. web-sessions asks again, with the public suffixes. */
const goesTo = (
  hosts: readonly string[],
  { domain, host_only: alone }: OwnCookie
) =>
  domain.includes(".") &&
  hosts.some(
    (host) => host === domain || (!alone && host.endsWith(`.${domain}`))
  );

const ESCAPES = new Map([
  ["n", "\n"],
  ["r", "\r"],
  ["t", "\t"],
]);

/** One character of `$'…'` after its backslash, and where the text goes on. */
const escaped = (text: string, at: number): [string, number] => {
  const code = /^(?:u(?<u>[\da-f]{4})|x(?<x>[\da-f]{2}))/iu.exec(
    text.slice(at, at + 5)
  );
  const digits = code?.groups?.u ?? code?.groups?.x;
  if (digits !== undefined) {
    return [
      String.fromCodePoint(Number.parseInt(digits, 16)),
      at + digits.length + 1,
    ];
  }
  const char = text[at] ?? "";
  return [ESCAPES.get(char) ?? char, at + 1];
};

/** Reads one quoted part from just after its opening quote. */
const quoted = (
  text: string,
  from: number,
  quote: string,
  ansi: boolean
): [string, number] => {
  let out = "";
  let at = from;
  while (at < text.length && text[at] !== quote) {
    const next = text[at + 1] ?? "";
    if (text[at] !== "\\" || (quote === "'" && !ansi)) {
      out += text[at];
      at += 1;
    } else if (ansi) {
      const [char, after] = escaped(text, at + 1);
      out += char;
      at = after;
    } else {
      // Between double quotes a backslash only escapes these.
      out += '"$\\`'.includes(next) ? next : `\\${next}`;
      at += 2;
    }
  }
  return [out, at + 1];
};

/** What stands at one place of a command: a part of a word, or none between two, and what follows. */
interface Piece {
  readonly next: number;
  readonly part?: string;
}

const pieceAt = (text: string, at: number): Piece => {
  const char = text[at] ?? "";
  const following = text[at + 1] ?? "";
  if (/\s/u.test(char)) {
    return { next: at + 1 };
  }
  if (char === "$" && following === "'") {
    const [part, next] = quoted(text, at + 2, "'", true);
    return { next, part };
  }
  if (char === "'" || char === '"') {
    const [part, next] = quoted(text, at + 1, char, false);
    return { next, part };
  }
  if (char !== "\\") {
    return { next: at + 1, part: char };
  }
  // At a line's end it only joins two lines; a field of one line has dropped the line's end.
  return /^\s?$/u.test(following)
    ? { next: at + 1 }
    : { next: at + 2, part: following };
};

/** The command's words, as the shell it was copied for would split them. Nothing is expanded. */
const wordsOf = (command: string): readonly string[] => {
  // "Copy as cURL (cmd)" puts a caret before whatever Windows' shell would take for its own.
  const text = /\^["\s]/u.test(command)
    ? command.replaceAll(/\^(?<char>[\s\S])/gu, "$<char>")
    : command;
  const words: string[] = [];
  let word: string | undefined;
  let at = 0;
  while (at < text.length) {
    const { next, part } = pieceAt(text, at);
    if (part !== undefined) {
      word = (word ?? "") + part;
    } else if (word !== undefined) {
      words.push(word);
      word = undefined;
    }
    at = next;
  }
  return word === undefined ? words : [...words, word];
};

/** curl's options that stand alone in what a browser copies; every other one takes a word. */
const ALONE = new Set(["--compressed", "--globoff", "--insecure", "-g", "-k"]);

/** The address and the cookie lines of a copied command. Every other header is passed over. */
const partsOf = (words: readonly string[]) => {
  const lines: string[] = [];
  let address: string | undefined;
  for (let at = 1; at < words.length; at += 1) {
    const word = words[at] ?? "";
    if (!word.startsWith("-")) {
      address ??= word;
      continue;
    }
    if (ALONE.has(word)) {
      continue;
    }
    at += 1;
    const given = words[at] ?? "";
    if (word === "--url") {
      address ??= given;
    } else if (word === "-b" || word === "--cookie") {
      lines.push(given);
    } else if (
      (word === "-H" || word === "--header") &&
      /^cookie:/iu.test(given)
    ) {
      lines.push(given.slice("cookie:".length));
    }
  }
  return { address, lines };
};

const fromCommand = (text: string, hosts: readonly string[]): OwnSignIn => {
  const { address, lines } = partsOf(wordsOf(text));
  const url = URL.parse(address ?? "");
  if (url === null) {
    return { kind: "nothing" };
  }
  if (!hosts.includes(url.hostname)) {
    return { kind: "elsewhere" };
  }
  const cookies = lines
    .flatMap((line) => line.split(";"))
    .flatMap((pair): readonly OwnCookie[] => {
      const equals = pair.indexOf("=");
      const name = pair.slice(0, Math.max(equals, 0)).trim();
      return name === ""
        ? []
        : [
            {
              // A command does not say whom else a cookie goes to: it is this address's alone.
              domain: url.hostname,
              host_only: true,
              name,
              path: "/",
              secure: url.protocol === "https:",
              value: pair.slice(equals + 1).trim(),
            },
          ];
    });
  return cookies.length === 0
    ? { kind: "nothing" }
    : { cookies, kind: "read", others: 0 };
};

/** Some exporters write milliseconds: read as seconds, that is after the year 5000. */
const inSeconds = (time: number) => (time > 1e11 ? time / 1000 : time);

const SAME_SITE = new Map([
  ["lax", "Lax"],
  ["no_restriction", "None"],
  ["none", "None"],
  ["strict", "Strict"],
]);

/** With when it ends; a time that is none, zero or past counting is the end of the browser's session. */
const ending = (cookie: OwnCookie, time: number | undefined): OwnCookie =>
  time !== undefined && time > 0
    ? { ...cookie, expires: inSeconds(time) }
    : cookie;

/** One line of a cookies.txt: domain, subdomains, path, secure, end, name, value. */
const fromLine = (line: string): readonly OwnCookie[] => {
  const [host = "", shared = "", path = "", secure = "", end, name, value] =
    line.split("\t");
  const domain = bare(host.replace(/^#HttpOnly_/u, ""));
  if (name === undefined || name === "" || domain === "") {
    return [];
  }
  const cookie: OwnCookie = {
    domain,
    host_only: shared.trim().toUpperCase() !== "TRUE",
    http_only: host.startsWith("#HttpOnly_"),
    name,
    path: path === "" ? "/" : path,
    secure: secure.toUpperCase() === "TRUE",
    value: (value ?? "").trim(),
  };
  return [ending(cookie, Number(end))];
};

const Flag = Schema.optionalKey(Schema.NullOr(Schema.Boolean));
const Time = Schema.optionalKey(Schema.NullOr(Schema.Finite));
const Text = Schema.optionalKey(Schema.NullOr(Schema.String));

/** A cookie of a JSON file, by the names the exporters and browsers' own tools give its parts. */
const Entry = Schema.Struct({
  domain: Schema.NonEmptyString,
  expirationDate: Time,
  expires: Time,
  expiry: Time,
  hostOnly: Flag,
  host_only: Flag,
  httpOnly: Flag,
  http_only: Flag,
  name: Schema.NonEmptyString,
  path: Text,
  sameSite: Text,
  same_site: Text,
  secure: Flag,
  value: Schema.String,
});
const readEntry = Schema.decodeUnknownOption(Entry);
const readFile = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Union([
      Schema.Array(Schema.Unknown),
      Schema.Struct({ cookies: Schema.Array(Schema.Unknown) }),
    ])
  )
);

const fromEntry = (entry: typeof Entry.Type): OwnCookie => {
  const cookie: Mutable<OwnCookie> = {
    domain: bare(entry.domain),
    host_only:
      entry.hostOnly ??
      entry.host_only ??
      // Without a word on it the leading dot tells, as in a browser's own list.
      !entry.domain.trim().startsWith("."),
    name: entry.name,
    path: entry.path ?? "/",
    value: entry.value,
  };
  const httpOnly = entry.httpOnly ?? entry.http_only ?? undefined;
  if (httpOnly !== undefined) {
    cookie.http_only = httpOnly;
  }
  const site = entry.sameSite ?? entry.same_site ?? "";
  const sameSite = SAME_SITE.get(site.toLowerCase());
  if (sameSite !== undefined) {
    cookie.same_site = sameSite;
  }
  const secure = entry.secure ?? undefined;
  if (secure !== undefined) {
    cookie.secure = secure;
  }
  return ending(
    cookie,
    entry.expires ?? entry.expirationDate ?? entry.expiry ?? undefined
  );
};

const fromJson = (text: string): readonly OwnCookie[] =>
  Option.match(readFile(text), {
    onNone: () => [],
    onSome: (file) =>
      ("cookies" in file ? file.cookies : file).flatMap((entry) =>
        Option.toArray(readEntry(entry)).map(fromEntry)
      ),
  });

const fromFile = (text: string, hosts: readonly string[]): OwnSignIn => {
  const all = /^\s*[[{]/u.test(text)
    ? fromJson(text)
    : text
        .split(/\r?\n/u)
        // #HttpOnly_ marks a cookie scripts cannot read, not a comment.
        .filter(
          (line) => !line.startsWith("#") || line.startsWith("#HttpOnly_")
        )
        .flatMap(fromLine);
  const cookies = all.filter((cookie) => goesTo(hosts, cookie));
  return all.length === 0
    ? { kind: "nothing" }
    : { cookies, kind: "read", others: all.length - cookies.length };
};

/** The service's cookies in what was pasted or chosen. `hosts` are its own, by name alone. */
export const readOwnSignIn = (
  text: string,
  hosts: readonly string[]
): OwnSignIn => {
  if (text.length > LONGEST) {
    return { kind: "nothing" };
  }
  return /^\s*curl(?:\.exe)?\s/iu.test(text)
    ? fromCommand(text.trim(), hosts)
    : fromFile(text, hosts);
};
