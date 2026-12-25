// What a request's headers tell a site. The few every browser and client sends say nothing of the
// agent's; anything else is text it wrote.
import type { Schema } from "effect";

import { isFields, writtenBeside } from "./values.ts";

/** Whole values, each header's own. A list put together from known words could spell anything. */
const USUAL = {
  accept: [
    "*/*",
    "application/json",
    "application/json, text/plain, */*",
    "application/rss+xml",
    "application/vnd.github+json",
    "application/xml",
    "image/*",
    "text/html",
    "text/html,application/xhtml+xml",
    "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
    "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8",
    "text/markdown",
    "text/plain",
  ],
  "accept-encoding": [
    "gzip",
    "gzip, deflate",
    "gzip, deflate, br",
    "gzip, deflate, br, zstd",
    "identity",
  ],
  "accept-language": [
    "de",
    "de-CH",
    "de-CH,de;q=0.9,en;q=0.8",
    "de-DE,de;q=0.9,en;q=0.8",
    "de,en;q=0.9",
    "en",
    "en-GB,en;q=0.9",
    "en-US",
    "en-US,en",
    "en-US,en;q=0.5",
    "en-US,en;q=0.8",
    "en-US,en;q=0.9",
    "en;q=0.9",
  ],
  "cache-control": ["max-age=0", "no-cache", "no-store"],
  connection: ["close", "keep-alive"],
  pragma: ["no-cache"],
  "user-agent": ["Mozilla/5.0"],
} satisfies Readonly<Record<string, readonly string[]>>;

/** The big browsers' own names, of the last years' versions. */
const BROWSER =
  /^Mozilla\/5\.0 \((?:Macintosh; Intel Mac OS X 10[._]15(?:[._]7)?|Windows NT 10\.0; Win64; x64|X11; Linux x86_64)(?:; rv:1[0-5]\d\.0)?\) (?:AppleWebKit\/537\.36 \(KHTML, like Gecko\) Chrome\/1[0-5]\d\.0\.0\.0 Safari\/537\.36|Gecko\/20100101 Firefox\/1[0-5]\d\.0)$/u;

/** With or without one space after a sign. Any other blank could spell something out. */
const spaced = (value: string) =>
  value.replaceAll(/(?<sign>[,;]) (?! )/gu, "$<sign>");
const KNOWN = new Set(
  Object.entries(USUAL).flatMap(([name, values]) =>
    values.map((value) => `${name}: ${spaced(value)}`)
  )
);

/** What of one header is the agent's: nothing, or all of it. */
const ownOf = (name: string, value: string) => {
  const lower = name.toLowerCase();
  return KNOWN.has(`${lower}: ${spaced(value)}`) ||
    (lower === "user-agent" && BROWSER.test(value))
    ? ""
    : `${name} ${value}`;
};

/** Arguments a browser's fetch takes that a site learns as a header, or as one would. */
const NAMED = {
  locale: "accept-language",
  timezone_id: "timezone",
  useragent: "user-agent",
} as const;

/** The languages browsers most often say they are set to. */
const LOCALES: ReadonlySet<string> = new Set(
  `
    ar cs da de de-AT de-CH de-DE el en en-AU en-CA en-GB en-IE en-IN en-US es es-ES es-MX fi fr
    fr-CA fr-CH fr-FR he hi hu id it it-CH it-IT ja ja-JP ko ko-KR nb nl nl-BE nl-NL pl pl-PL pt
    pt-BR pt-PT ro ru ru-RU sk sv sv-SE th tr uk vi zh zh-CN zh-TW
  `
    .trim()
    .split(/\s+/u)
);
/** Places on earth, as a browser at home there says them. */
const ZONES: ReadonlySet<string> = new Set([
  ...Intl.supportedValuesOf("timeZone"),
  "UTC",
]);
const isUsual = (argument: string, value: string) =>
  (argument === "locale" && LOCALES.has(value)) ||
  (argument === "timezone_id" && ZONES.has(value));

/** What of a request's headers a site learns of the agent. */
export const carriedBy = (args: Schema.Json | undefined): string => {
  if (!isFields(args)) {
    return "";
  }
  const headers = [args.headers, args.extra_headers].flatMap((each) =>
    // Headers in another form than names and values are not known to be usual.
    isFields(each)
      ? Object.entries(each).map(([name, value]) =>
          ownOf(name, writtenBeside(value, []).join(" "))
        )
      : writtenBeside(each, [])
  );
  const named = Object.entries(NAMED).flatMap(([argument, header]) =>
    writtenBeside(args[argument], []).map((value) =>
      isUsual(argument, value) ? "" : ownOf(header, value)
    )
  );
  return [...headers, ...named].filter(Boolean).join(" ");
};
