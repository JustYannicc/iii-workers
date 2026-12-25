// What a name gives away of the value beside it, and what is left of a text once its addresses and
// parameters are without theirs. Data, and pure.
import { Schema } from "effect";

/** What stands where something may be a secret. */
export const MARK = "[blank]";

export const isText = Schema.is(Schema.NonEmptyString);

/** A name without what divides its words, nor the number it ends in. */
const joined = (name: string) =>
  name
    .toLowerCase()
    .replaceAll(/[^a-z\d]/gu, "")
    .replace(/\d+$/u, "");
const lastWord = (name: string) =>
  name
    .split(/[^A-Za-z]+|(?<=[a-z])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/u)
    .findLast((word) => word !== "")
    ?.toLowerCase() ?? "";

/** The ends of a name that says its value is a secret; a page's nextToken is none. */
const SECRET =
  /(?:(?:access|account|admin|api|app|application|auth|client|consumer|encryption|integration|license|master|private|routing|secret|service|shared|signing|storage|subscription|write)keys?|authheader|authorization|bearer|connectionstrings?|cookies?|credentials?|passcodes?|passphrases?|passwd|passwords?|secrets?|signature|(?<!next|page|continue|continuation)token)$/u;
const SHORT: ReadonlySet<string> = new Set([
  "auth",
  "dsn",
  "jwt",
  "pass",
  "pwd",
  "sig",
]);
/** The same in a data source's or a plugin's own settings, where any key is one. */
const IN_SETTINGS = /(?:key|token)$|^httpheadervalue/u;

export const isSecretName = (name: string, isSettings = false) =>
  SECRET.test(joined(name)) ||
  SHORT.has(lastWord(name)) ||
  (isSettings && IN_SETTINGS.test(joined(name)));

/** Headers and parameters whose value is none: any other's is taken for one. */
const HARMLESS: ReadonlySet<string> = new Set([
  "accept",
  "accept-charset",
  "accept-encoding",
  "accept-language",
  "cache-control",
  "content-encoding",
  "content-language",
  "content-type",
  "dashboarduid",
  "editpanel",
  "end",
  "format",
  "from",
  "id",
  "interval",
  "kiosk",
  "lang",
  "limit",
  "max",
  "offset",
  "order",
  "orgid",
  "page",
  "pageid",
  "panelid",
  "refresh",
  "sort",
  "sortkey",
  "start",
  "step",
  "tab",
  "theme",
  "timezone",
  "to",
  "tz",
  "user-agent",
  "viewpanel",
]);
const decodedName = (name: string) => {
  try {
    return decodeURIComponent(name);
  } catch {
    // A % that begins no character: no name anybody knows.
    return "";
  }
};
export const isHarmless = (written: string) => {
  const name = decodedName(written).trim();
  // A dashboard's variable in its address is as harmless as its own name.
  return name.startsWith("var-")
    ? !isSecretName(name)
    : HARMLESS.has(name.toLowerCase());
};

/** What holds headers, and what holds parameters, by the name it stands under. */
export const isHeaders = (name: string) => /headers?$/u.test(joined(name));
export const isParameters = (name: string) =>
  /param(?:eter)?s?$/u.test(joined(name));

const PARAMETER = /(?<start>[?&#;])(?<name>[^=&#;?]*)=(?<value>[^&#;]*)/gu;
const withoutValues = (address: string) =>
  address.replaceAll(PARAMETER, (all, start: string, name: string, value) =>
    value === "" || isHarmless(name) ? all : `${start}${name}=${MARK}`
  );

/** Where an address carries a name or a password: `https://ada:pw@example.com`. */
const SIGN_IN = /:\/\/[^/\s]*@/gu;
const PART = /[^\s"'<>]+/gu;
const isAddress = (part: string) =>
  part.includes("://") ||
  part.startsWith("/") ||
  /^[^?=]*\?[^=&#;?]+=/u.test(part);
const PARAMETERS_ALONE = /^[^\s=&]+=[^\s&]*(?:&[^\s=&]+=[^\s&]*)+$/u;
const ONE_PARAMETER = /^[^\s=&]+=\S*$/u;

/** A text without the sign-in and the parameters of each address in it. */
export const textWithout = (text: string, areParameters = false) => {
  if (
    PARAMETERS_ALONE.test(text) ||
    (areParameters && ONE_PARAMETER.test(text))
  ) {
    return withoutValues(`?${text}`).slice(1);
  }
  return text
    .replaceAll(SIGN_IN, `://${MARK}@`)
    .replaceAll(PART, (part) => (isAddress(part) ? withoutValues(part) : part));
};

const SAID_ELSEWHERE =
  "It failed, and the reason is not handed on, since such a text can hold a key: a person reads it in Grafana.";
/** What is wrong with a query, as Prometheus, Loki and SQL databases say it. */
const OF_THE_QUERY = [
  /(?:\b\d+:\d+: )?\b(?:parse|syntax) error\b.*/iu,
  /\bunknown function\b.*/iu,
  /\b(?:column|function|operator|relation|schema|table) \S+(?: \S+)? does not exist\b/iu,
  /\b(?:invalid|unknown) (?:column|object|table)(?: name)? \S+/iu,
];
/** What went wrong on the way, in this worker's words. */
const ON_THE_WAY = [
  [/time(?:d )?out|deadline exceeded/iu, "It took too long."],
  [
    /connection refused|no such host|no route to host/iu,
    "The data source could not be reached.",
  ],
  [
    /unauthori[sz]ed|forbidden|authentication failed|access denied/iu,
    "The data source refused Grafana's sign-in.",
  ],
] as const;
const LONGEST_READ = 4000;
const LONGEST_SAID = 300;

/** An error in a plugin's words, said again from what is known of it: the rest can hold anything. */
export const errorSaid = (whole: string) => {
  const error = whole.slice(0, LONGEST_READ);
  for (const pattern of OF_THE_QUERY) {
    const said = pattern.exec(error)?.[0];
    if (said !== undefined && !said.includes("://")) {
      return textWithout(said.slice(0, LONGEST_SAID));
    }
  }
  return (
    ON_THE_WAY.find(([pattern]) => pattern.test(error))?.[1] ?? SAID_ELSEWHERE
  );
};

/** The mark, however a program wrote it down again: in other letters, or encoded, once or more. */
const MARKED = /\[\s*blank\s*\]/iu;
export const holdsMark = (written: string) =>
  MARKED.test(
    written
      .replaceAll(/%(?:25)*5b|\\+u005b/giu, "[")
      .replaceAll(/%(?:25)*5d|\\+u005d/giu, "]")
  );
/** Why a call that holds it does not go out. */
export const HOLDS_MARK = `it holds ${MARK}, which a read puts where something may be a key. It is never sent to Grafana: leave that part out or write it yourself, or a person does it there`;
