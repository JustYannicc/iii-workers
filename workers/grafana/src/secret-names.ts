// What a name gives away of the value beside it, and what is left of a text once its addresses and
// parameters are without theirs. Data, and pure.
import { Schema } from "effect";

/** What stands where something may be a secret. */
export const MARK = "[blank]";

export const isText = Schema.is(Schema.NonEmptyString);

/** No name is as long; one that is, is read as far as this. */
const LONGEST_NAME = 200;
const wordsIn = (name: string) =>
  name
    .slice(0, LONGEST_NAME)
    .split(/[^A-Za-z]+|(?<=[a-z])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/u)
    .filter((word) => word !== "")
    .map((word) => word.toLowerCase());

/** What says, wherever it stands in a name, that its value is a secret. */
const SECRET =
  /(?:access|account|admin|api|app|application|auth|client|consumer|encryption|integration|license|master|private|routing|secret|service|shared|signing|storage|subscription|write)keys?(?!board|word)|authheader|authorization|bearer|conn(?:ection)?str|cookie|credential|jwt|pass(?:code|phrase|wd|word)|secret|serviceaccountjson|signature$|token|(?:admin|db|mail|root|smtp|sql|user)pass$/u;
/** The same for a word of its own; those of the second list say it only at the end. */
const WORDS: ReadonlySet<string> = new Set(["pass", "pwd"]);
const LAST_WORDS: ReadonlySet<string> = new Set(["auth", "dsn", "sig"]);
/** What such a name holds instead when its last word is one of these: how many, of which kind, where. */
const ABOUT =
  "budget|column|count|endpoint|expiration|expires|expiry|id|length|lifetime|limit|name|path|policy|preferences|rate|size|ttl|type|uri|url|usage";
const ABOUT_WORD = new RegExp(`^(?:${ABOUT})$`, "u");
/** The same at the end of a name written as one word. */
const ABOUT_END = new RegExp(`(?:${ABOUT})$`, "u");
/** Counts of tokens, a page's next one, and words that only begin alike. */
const HARMLESS_NAMES =
  /^(?:.*(?:continuation|continue|next|page)token|(?!.*(?:access|api|auth|bearer|refresh|service|session)tokens$).*tokens|secretar.*|tokeni[sz].*)$/u;
/** In a data source's or a plugin's own settings any key is one. */
const IN_SETTINGS = /(?:key|token)$|^httpheadervalue/u;

export const isSecretName = (name: string, isSettings = false) => {
  const words = wordsIn(name);
  const joined = words.join("");
  const isAbout =
    words.length > 1
      ? ABOUT_WORD.test(words.at(-1) ?? "")
      : ABOUT_END.test(joined);
  if (isAbout || HARMLESS_NAMES.test(joined)) {
    return false;
  }
  return (
    SECRET.test(joined) ||
    words.some((word) => WORDS.has(word)) ||
    LAST_WORDS.has(words.at(-1) ?? "") ||
    (isSettings && IN_SETTINGS.test(joined))
  );
};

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
export const isHeaders = (name: string) =>
  /headers?$/u.test(wordsIn(name).join(""));
export const isParameters = (name: string) =>
  /param(?:eter)?s?$/u.test(wordsIn(name).join(""));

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
/** Whether a text is an address and nothing else. */
export const isOneAddress = (text: string) =>
  /^[a-z][a-z\d+.-]*:\/\/\S+$/iu.test(text.trim());
const PARAMETERS_ALONE = /^[^\s=&]+=[^\s&]*(?:&[^\s=&]+=[^\s&]*)+$/u;
const ONE_PARAMETER = /^[^\s=&]+=\S*$/u;

/** A header written as one text, `Authorization: Bearer …`. */
const HEADER = /^(?<name>[\w-]+)\s*:\s*\S/u;
export const headerWithout = (text: string) => {
  const name = HEADER.exec(text)?.groups?.name;
  return name === undefined || isHarmless(name) ? text : `${name}: ${MARK}`;
};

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

/** What a line says behind a text that holds it. */
export const leftOut = (text: string) =>
  holdsMark(text) ? ` (${MARK} is a part left out here)` : "";
